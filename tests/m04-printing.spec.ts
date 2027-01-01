import { test, expect, Page } from '@playwright/test';
import { waitForAppReady, dismissInfoDialog } from './helpers/app';

/**
 * Fake M04AS, modelled on measurements from a real one:
 * - announces 7 write credits on connect and returns one per write consumed
 * - rejects writes without response over 244 bytes (Windows, MTU 247)
 * - stops consuming data ~21 raster writes in, when the head starts, unless
 *   something is subscribed to the status characteristic (0xff01)
 */
function installFakeM04(alwaysStall: boolean) {
  const printer = ((window as any).printer = { width: 0, expected: 0, received: 0, slowWrites: 0 });
  let statusSubscribed = false;
  let rasterWrites = 0;

  const makeChar = () => Object.assign(new EventTarget(), {
    value: null as DataView | null,
    properties: { write: true, writeWithoutResponse: true },
    startNotifications: async () => {},
    stopNotifications: async () => {},
  }) as any;
  const write = makeChar();
  const notify = makeChar();
  const status = makeChar();

  const grant = (count: number) => {
    notify.value = new DataView(new Uint8Array([0x01, count]).buffer);
    notify.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  notify.startNotifications = async () => { setTimeout(() => grant(7), 10); };
  status.startNotifications = async () => { statusSubscribed = true; };

  const consume = (buffer: ArrayBuffer) => {
    const b = new Uint8Array(buffer);
    if (printer.received < printer.expected) {
      if (++rasterWrites > 21 && (alwaysStall || !statusSubscribed)) return;
      printer.received += b.length;
    } else if (b[0] === 0x1d && b[1] === 0x76) {
      printer.width = b[4] + b[5] * 256;
      printer.expected += printer.width * (b[6] + b[7] * 256);
    }
    setTimeout(() => grant(1), 1);
  };
  write.writeValueWithoutResponse = async (buffer: ArrayBuffer) => {
    if (buffer.byteLength > 244) throw new Error('GATT operation failed for unknown reason.');
    consume(buffer);
  };
  write.writeValue = async (buffer: ArrayBuffer) => { printer.slowWrites++; consume(buffer); };

  const chars: Record<number, any> = { 0xff01: status, 0xff02: write, 0xff03: notify };
  const device = new EventTarget() as any;
  device.name = 'M04AS';
  device.watchAdvertisements = async () => {
    setTimeout(() => device.dispatchEvent(new Event('advertisementreceived')), 1);
  };
  device.gatt = {
    connected: false,
    connect: async () => {
      device.gatt.connected = true;
      return { getPrimaryService: async () => ({ getCharacteristic: async (uuid: number) => chars[uuid] }) };
    },
  };
  Object.defineProperty(navigator, 'bluetooth', {
    value: { requestDevice: async () => device, getDevices: async () => [] },
  });
}

async function openWithPrinter(page: Page, { alwaysStall = false } = {}) {
  await page.addInitScript(installFakeM04, alwaysStall);
  await page.goto('/');
  await waitForAppReady(page);
  await dismissInfoDialog(page);
  await page.click('#add-text');
}

async function connect(page: Page) {
  await page.click('#connect-btn');
  await expect(page.locator('#status-message')).toHaveText(/^Connected/);
}

const printerState = (page: Page) => page.evaluate(() => (window as any).printer);

test.describe('M04-series printing', () => {
  test('the whole label reaches the printer', async ({ page }) => {
    await openWithPrinter(page);
    await connect(page);
    await page.click('#print-btn');
    await expect(page.locator('#status-message')).toHaveText('Print complete!', { timeout: 20_000 });

    const { width, expected, received, slowWrites } = await printerState(page);
    expect(width).toBe(75);
    expect(expected).toBeGreaterThan(0);
    expect(received).toBe(expected);
    expect(slowWrites).toBe(0);
  });

  test('a stalled printer is reported instead of "Print complete!"', async ({ page }) => {
    await openWithPrinter(page, { alwaysStall: true });
    await connect(page);
    await page.click('#print-btn');
    await expect(page.locator('#status-message')).toHaveText(/stopped accepting data/, { timeout: 20_000 });
  });

  test('a paper width chosen before connecting is kept', async ({ page }) => {
    await openWithPrinter(page);
    await page.click('#print-settings-btn');
    await page.selectOption('#printer-model', 'm04s-110');
    await page.click('#print-settings-save');
    await connect(page);
    await page.click('#print-btn');
    await expect(page.locator('#status-message')).toHaveText('Print complete!', { timeout: 20_000 });

    expect((await printerState(page)).width).toBe(154);
  });
});
