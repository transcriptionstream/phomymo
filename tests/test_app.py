"""Run from the repo with uv run --with aiohttp --with bleak python -m unittest discover -s tests."""

import asyncio
import random
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from aiohttp import WSCloseCode, WSServerHandshakeError
from aiohttp.test_utils import AioHTTPTestCase, TestClient, TestServer

import app


class BridgeTests(AioHTTPTestCase):
    async def get_application(self):
        return app.create_app()

    async def connect(self, origin="http://" + app.ADDRESS, path="/bluetooth", **kwargs):
        return await self.client.ws_connect(
            path, origin=origin, headers={"Host": app.ADDRESS}, **kwargs
        )

    async def test_bluetooth_modes(self):
        for mode in ("auto", "browser", "python"):
            with self.subTest(mode=mode):
                async with TestClient(TestServer(app.create_app(mode))) as client:
                    for path in ("/", "/index.html"):
                        response = await client.get(path)
                        self.assertEqual(response.status, 200)
                        html = await response.text()
                        if mode == "browser":
                            self.assertNotIn('name="local-bluetooth"', html)
                        else:
                            self.assertIn(f'name="local-bluetooth" content="{mode}"', html)
                    response = await client.get("/bluetooth")
                    self.assertEqual(response.status, 404 if mode == "browser" else 403)

    async def test_other_sites_cannot_scan(self):
        with patch.object(app.BleakScanner, "discover") as scan:
            with self.assertRaises(WSServerHandshakeError) as denied:
                await self.connect("https://example.org")
            self.assertEqual(denied.exception.status, 403)
            scan.assert_not_called()

    async def test_discovery(self):
        printers = ["D30", "D110", "m110", "P12 Pro", "A30", "M02S", "M04S",
                    "D520", "Q199E", "Phomemo"]
        names = printers + ["PM-241", "Headphones", "Desktop", "Custom"]
        devices = {
            name: (SimpleNamespace(address="1234", name=name), SimpleNamespace(local_name=None))
            for name in names
        }
        with patch.object(app.BleakScanner, "discover", return_value=devices):
            for path, expected in [("/bluetooth", printers), ("/bluetooth?all=1", names)]:
                ws = await self.connect(path=path)
                self.assertEqual((await ws.receive_json())["printers"],
                                 [f"{name} (1234)" for name in expected])
                await ws.close()

    async def test_shutdown_during_scan(self):
        scanning = asyncio.Event()

        async def discover(**kwargs):
            scanning.set()
            await asyncio.Event().wait()

        with patch.object(app.BleakScanner, "discover", side_effect=discover):
            async with asyncio.timeout(3):
                ws = await self.connect()
                await scanning.wait()
                await asyncio.gather(self.server.close(), ws.receive())
            self.assertEqual(ws.close_code, WSCloseCode.GOING_AWAY)

    async def test_shutdown_with_picker_open(self):
        devices = {"D30": (SimpleNamespace(address="1234"), SimpleNamespace(local_name="D30"))}
        with patch.object(app.BleakScanner, "discover", return_value=devices):
            ws = await self.connect()
            await ws.receive_json()
            async with asyncio.timeout(3):
                await asyncio.gather(self.server.close(), ws.receive())
            self.assertEqual(ws.close_code, WSCloseCode.GOING_AWAY)

    async def test_shutdown_releases_connected_printer(self):
        devices = {"D30": (SimpleNamespace(address="1234"), SimpleNamespace(local_name="D30"))}
        with patch.object(app.BleakScanner, "discover", return_value=devices), \
                patch.object(app, "BleakClient") as client:
            printer = client.return_value.__aenter__.return_value
            printer.services.get_characteristic = {app.WRITE: SimpleNamespace(properties=["write"])}.get
            ws = await self.connect()
            await ws.receive_json()
            await ws.send_str("0")
            self.assertIn("connected", await ws.receive_json())
            async with asyncio.timeout(3):
                await asyncio.gather(self.server.close(), ws.receive())
            client.return_value.__aexit__.assert_awaited_once()
            self.assertEqual(ws.close_code, WSCloseCode.GOING_AWAY)

    async def test_write_with_response_without_notifications(self):
        devices = {"M110": (SimpleNamespace(address="1234"), SimpleNamespace(local_name="M110"))}
        with patch.object(app.BleakScanner, "discover", return_value=devices), \
                patch.object(app, "BleakClient") as client:
            printer = client.return_value.__aenter__.return_value
            logs = self.enterContext(self.assertLogs(app.log, level="INFO"))
            char = SimpleNamespace(properties=["write"])
            printer.services.get_characteristic = {app.WRITE: char}.get
            printer.write_gatt_char = AsyncMock()
            ws = await self.connect(compress=15)
            await ws.receive_json()
            await ws.send_str("0")
            self.assertEqual(await ws.receive_json(), {"connected": "M110", "notifications": False})
            # This full-size packet grows when compressed.
            data = random.Random(1).randbytes(512)
            await ws.send_bytes(data)
            self.assertEqual(await ws.receive_json(), {"ok": True})
            printer.write_gatt_char.assert_awaited_once_with(char, data, response=True)
            await ws.close()
            output = "\n".join(logs.output)
            self.assertIn("Connected to M110", output)
            self.assertIn("Disconnected from M110", output)
            self.assertNotIn("512 bytes", output)

    async def test_printer_session(self):
        device = SimpleNamespace(address="1234")
        devices = {
            "other": (device, SimpleNamespace(local_name="Headphones")),
            "printer": (device, SimpleNamespace(local_name="D30-Test")),
        }
        with patch.object(app.BleakScanner, "discover", return_value=devices), \
                patch.object(app, "BleakClient") as client:
            printer = client.return_value.__aenter__.return_value
            logs = self.enterContext(self.assertLogs(app.log, level="DEBUG"))
            printer.services.get_characteristic = lambda uuid: SimpleNamespace(
                properties=["write-without-response"], max_write_without_response_size=20
            )
            printer.start_notify = AsyncMock()
            printer.write_gatt_char = AsyncMock()
            ws = await self.connect()
            self.assertEqual(await ws.receive_json(), {"printers": ["D30-Test (1234)"]})
            second = await self.connect()
            self.assertIn("error", await second.receive_json())
            await second.close()
            await ws.send_str("0")
            self.assertEqual(await ws.receive_json(), {"connected": "D30-Test", "notifications": True})
            await printer.start_notify.call_args.args[1](None, bytearray([26, 4, 85]))
            self.assertEqual(await ws.receive_bytes(), bytes([26, 4, 85]))
            data = b"private label".ljust(128, b" ")
            await ws.send_bytes(data)
            self.assertEqual(await ws.receive_json(), {"ok": True})
            writes = printer.write_gatt_char.await_args_list
            self.assertEqual(b"".join(call.args[1] for call in writes), data)
            self.assertTrue(all(len(call.args[1]) <= 20 for call in writes))

            # Some Bluetooth backends echo the failed payload in the exception.
            printer.write_gatt_char.side_effect = OSError("failed to send private label")
            await ws.send_bytes(data)
            self.assertEqual(await ws.receive_json(), {
                "error": "FF02 write failed after 128 bytes (OSError)"
            })
            await ws.close()
            output = "\n".join(logs.output)
            self.assertIn("FF03 notifications enabled", output)
            self.assertIn("FF03 notification, 3 bytes", output)
            self.assertIn("Sent 128 bytes in 7 BLE writes", output)
            self.assertIn("Session sent 128 bytes", output)
            self.assertIn("FF02 write failed after 128 bytes (OSError)", output)
            self.assertIn("Traceback", output)
            self.assertNotIn("private label", output)
            self.assertNotIn("Headphones", output)
