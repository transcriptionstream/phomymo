#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["aiohttp>=3.12,<4", "bleak>=2,<4"]
# ///
"""Serve the local Phomymo designer and Bluetooth bridge."""

import argparse
import asyncio
import json
import logging
import webbrowser
from pathlib import Path
from time import monotonic

from aiohttp import WSCloseCode, WSMsgType, web
from bleak import BleakClient, BleakScanner
from bleak.uuids import normalize_uuid_16

log = logging.getLogger("phomymo")

WEB = Path(__file__).parent / "src" / "web"
HOST = "127.0.0.1"
PORT = 8765
ADDRESS = f"{HOST}:{PORT}"
MAX_WRITE = 512  # Largest chunk sent by the TSPL protocol
WRITE = normalize_uuid_16(0xFF02)
NOTIFY = normalize_uuid_16(0xFF03)


def printer_prefixes():
    definitions = json.loads((WEB / "printers.json").read_text(encoding="utf-8"))
    # PM-241 uses Bluetooth Classic. Some printers advertise a brand or a
    # Q-series identifier instead of the model (e.g. M110S).
    prefixes = {
        pattern.upper()
        for printer in definitions["printers"] if printer["id"] != "pm241"
        for pattern in printer["namePatterns"] if len(pattern) > 1
    }
    prefixes.update(("PHOMEMO", "MR.IN"))
    # Keep D110 and Q199E-style names without matching every D or Q device.
    prefixes.update(f"{series}{digit}" for series in "DQ" for digit in range(10))
    return tuple(prefixes)


async def session(ws, show_all=False):
    prefixes = printer_prefixes()
    log.info("Scanning for %s...", "named BLE devices" if show_all else "Bluetooth printers")
    started = monotonic()
    results = await BleakScanner.discover(timeout=5, return_adv=True)
    printers = []
    for device, advertisement in results.values():
        name = advertisement.local_name or device.name or ""
        if name and (show_all or name.upper().startswith(prefixes)):
            printers.append((device, name))
    log.debug("Scan took %.2f s, %d devices detected", monotonic() - started, len(results))
    if not printers:
        if show_all:
            raise ValueError("No named Bluetooth devices found. Check that the printer is on.")
        raise ValueError("No printers found. Turn on your printer or Shift-click Connect "
                         "to show all named BLE devices.")

    kind = "named device" if show_all else "printer candidate"
    log.info("Found %d %s%s", len(printers), kind, "" if len(printers) == 1 else "s")
    await ws.send_json({"printers": [f"{name} ({device.address[-4:]})"
                                     for device, name in printers]})
    choice = await ws.receive(timeout=90)
    if choice.type != WSMsgType.TEXT:
        log.debug("Printer selection cancelled")
        return
    if not choice.data.isdecimal():
        raise ValueError("Invalid printer selection")
    index = int(choice.data)
    if not 0 <= index < len(printers):
        raise ValueError("Invalid printer selection")
    device, name = printers[index]

    # Bluetooth names come from nearby devices. Escape control characters in logs.
    display_name = ascii(name)[1:-1]
    log.info("Connecting to %s...", display_name)
    started = monotonic()

    def disconnected(client):
        if not ws.closed:
            log.warning("Bluetooth link lost for %s", display_name)
            asyncio.create_task(ws.close())

    async def notify(characteristic, data):
        log.debug("FF03 notification, %d bytes", len(data))
        if not ws.closed:
            await ws.send_bytes(data)

    async with BleakClient(device, disconnected_callback=disconnected, timeout=15) as client:
        log.debug("BLE connection established in %.2f s", monotonic() - started)
        char = client.services.get_characteristic(WRITE)
        if not char or not {"write", "write-without-response"}.intersection(char.properties):
            raise ValueError("This device has no writable Bluetooth characteristic FF02.")
        response = "write-without-response" not in char.properties
        log.debug("FF02 properties %s, writing %s response",
                  ", ".join(char.properties), "with" if response else "without")
        notifications = False
        if client.services.get_characteristic(NOTIFY):
            try:
                await client.start_notify(NOTIFY, notify)
                notifications = True
            except Exception as error:
                log.warning("Printer status unavailable (%s)", error, exc_info=log.isEnabledFor(logging.DEBUG))
        log.debug("FF03 notifications %s", "enabled" if notifications else "unavailable")

        log.info("Connected to %s", display_name)
        try:
            await ws.send_json({"connected": name, "notifications": notifications})
            await transfer(ws, client, char, response)
        finally:
            log.info("Disconnected from %s", display_name)


async def transfer(ws, client, char, response):
    started = monotonic()
    total = writes = 0
    try:
        async for message in ws:
            if message.type != WSMsgType.BINARY:
                raise ValueError("Expected printer bytes")
            size = MAX_WRITE if response else char.max_write_without_response_size
            before = monotonic()
            chunks = range(0, len(message.data), size)
            for offset in chunks:
                chunk = message.data[offset:offset + size]
                try:
                    async with asyncio.timeout(10):
                        await client.write_gatt_char(char, chunk, response=response)
                except Exception as error:
                    # Backend error messages may contain the bytes being written.
                    raise RuntimeError(f"FF02 write failed after {total} bytes "
                                       f"({type(error).__name__})") from None
                total += len(chunk)
                writes += 1
            log.debug("Sent %d bytes in %d BLE writes (%.1f ms)",
                      len(message.data), len(chunks), (monotonic() - before) * 1000)
            await ws.send_json({"ok": True})
    finally:
        log.debug("Session sent %d bytes in %d BLE writes over %.2f s",
                  total, writes, monotonic() - started)


def create_app(mode="auto"):
    async def index(request):
        html = (WEB / "index.html").read_text(encoding="utf-8")
        if mode != "browser":
            marker = f'<meta name="local-bluetooth" content="{mode}">'
            html = html.replace("<head>", f"<head>\n  {marker}", 1)
        return web.Response(text=html, content_type="text/html",
                            headers={"X-Frame-Options": "DENY", "Cache-Control": "no-store"})

    active_session = None

    async def shutdown(app):
        # Interrupt discovery or an open socket before aiohttp waits for
        # handlers to finish. Cancellation also exits the BleakClient context.
        if active_session is not None:
            active_session.cancel()

    async def bluetooth(request):
        nonlocal active_session
        if request.host != ADDRESS or request.headers.get("Origin") != f"http://{ADDRESS}":
            raise web.HTTPForbidden()
        # Deflate can expand a full TSPL chunk past aiohttp's frame limit.
        ws = web.WebSocketResponse(max_msg_size=MAX_WRITE + 1, compress=False,
                                   heartbeat=30, timeout=1)
        await ws.prepare(request)
        try:
            if active_session is not None:
                raise ValueError("Another tab is using the printer. Disconnect it first.")
            active_session = asyncio.current_task()
            try:
                await session(ws, show_all=request.query.get("all") == "1")
            finally:
                active_session = None
        except asyncio.CancelledError:
            await ws.close(code=WSCloseCode.GOING_AWAY)
            raise
        except Exception as error:
            reason = str(error) or type(error).__name__
            log.error("Bluetooth session failed (%s)", reason, exc_info=log.isEnabledFor(logging.DEBUG))
            if not ws.closed:
                await ws.send_json({"error": reason})
        finally:
            await ws.close()
        return ws

    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/index.html", index)
    if mode != "browser":
        app.on_shutdown.append(shutdown)
        app.router.add_get("/bluetooth", bluetooth)
    app.router.add_static("/", WEB)
    return app


async def serve(open_browser, mode):
    runner = web.AppRunner(create_app(mode), access_log=None)
    await runner.setup()
    try:
        await web.TCPSite(runner, HOST, PORT).start()
        url = f"http://{ADDRESS}/"
        log.info("Serving %s (Ctrl+C to quit)", url)
        log.debug("Bluetooth mode: %s", mode)
        if open_browser:
            try:
                opened = await asyncio.to_thread(webbrowser.open_new_tab, url)
            except (webbrowser.Error, OSError):
                opened = False
            if not opened:
                log.warning("Could not launch a browser. Open %s manually.", url)
        await asyncio.Event().wait()
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open", action="store_true", help="Open the designer in your default browser")
    parser.add_argument(
        "--bluetooth", choices=("auto", "browser", "python"), default="auto",
        help="Prefer Web Bluetooth when available (auto), disable the bridge (browser), "
             "or always use the Python bridge (python)",
    )
    parser.add_argument("--verbose", action="store_true",
                        help="Log Bluetooth setup, transfer sizes, timings and error traces")
    args = parser.parse_args()
    logging.basicConfig(format="%(asctime)s %(levelname)-7s %(message)s", datefmt="%H:%M:%S")
    log.setLevel(logging.DEBUG if args.verbose else logging.INFO)
    try:
        asyncio.run(serve(args.open, args.bluetooth))
    except KeyboardInterrupt:
        pass
