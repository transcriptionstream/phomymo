// Run with node --test tests/local-ble.test.mjs (Node 22.15+).
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// The web app uses ES modules inside a CommonJS package.
const web = new URL('../src/web/', import.meta.url);
registerHooks({
  load(url, context, next) {
    if (url.startsWith(web.href)) return next(url, { ...context, format: 'module' });
    return next(url, context);
  },
});
const { LocalBLETransport } = await import('../src/web/local-ble.js');

class MockSocket {
  static OPEN = 1;
  readyState = MockSocket.OPEN;

  constructor() {
    queueMicrotask(() => this.message({ connected: 'Test printer', notifications: true }));
  }

  message(data) {
    this.onmessage({ data: JSON.stringify(data) });
  }

  notify(...bytes) {
    this.onmessage({ data: new Uint8Array(bytes).buffer });
  }

  send() {}
}

globalThis.location = { href: 'http://127.0.0.1:8765/' };
globalThis.WebSocket = MockSocket;

test('P12 receives a reply that arrives before the write acknowledgement', async () => {
  const transport = new LocalBLETransport();
  await transport.connect();
  const sent = transport.send([0x1f, 0x11, 0x38]);
  transport.socket.notify(0x1a, 0x04, 85);
  transport.socket.message({ ok: true });
  await sent;
  assert.equal((await transport.waitForResponse(100)).getUint8(2), 85);
  assert.equal(transport.printerInfo.battery, 85);
  assert.equal(await transport.waitForResponse(1), null);
});

test('M110 handles split completion frames and cancellation', async () => {
  const transport = new LocalBLETransport();
  await transport.connect();
  const sent = transport.send([0x1f, 0xf0, 0x05, 0x00, 0x1f, 0xf0, 0x03, 0x00]);
  transport.socket.notify(0x1a, 0x0f);
  transport.socket.message({ ok: true });
  await sent;
  const completion = transport.waitForPrintComplete(100);
  transport.socket.notify(0x0c);
  assert.equal(await completion, 'complete');
  const cancellation = transport.waitForPrintComplete(100);
  transport.socket.notify(0x1a, 0x0b, 0xb8);
  assert.equal(await cancellation, 'cancelled');
});
