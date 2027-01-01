import { test, expect } from '@playwright/test';
import { waitForAppReady } from './helpers/app';

// Hold each operation until the test releases it. Use the real UI handlers
// and printer protocol without opening a device picker or writing to hardware.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { value: {} });
  });
  await page.route('https://**', route => route.abort());
  await page.route('**/ble.js*', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      const events = window.printerEvents = [];
      const wait = name => new Promise(resolve => { window[name] = resolve; });
      export class BLETransport {
        static isAvailable() { return true; }
        static getShared() { return printer; }
        onPrinterInfo = null;
        isConnected() { return this.connected; }
        getDeviceName() { return 'D30'; }
        async connect() {
          events.push('connect');
          await wait('selectPrinter');
          this.connected = true;
        }
        async queryAll() {
          events.push('query');
          await wait('finishQuery');
          events.push('query done');
        }
        async send() {
          if (!events.includes('print')) {
            events.push('print');
            await wait('finishPrint');
          }
        }
        async delay() {}
      }
      const printer = new BLETransport();
    `,
  }));
  await page.goto('/');
  await waitForAppReady(page);
  await page.dispatchEvent('#connect-btn', 'click');
});

test('Print joins a pending Connect instead of starting a second picker', async ({ page }) => {
  await page.dispatchEvent('#print-btn', 'click');
  expect(await page.evaluate('printerEvents')).toEqual(['connect']);
  await page.evaluate('selectPrinter()');
  await page.waitForFunction('window.finishPrint !== undefined');
  await page.dispatchEvent('#printer-info-refresh', 'click');
  expect(await page.evaluate('printerEvents')).toEqual(['connect', 'print']);
  await page.evaluate('finishPrint()');
  await expect(page.locator('#status-message')).toHaveText('Print complete!');
});

for (const trigger of ['automatic', 'manual']) {
  test(`Print waits for the entire ${trigger} status query`, async ({ page }) => {
    await page.evaluate('selectPrinter()');
    if (trigger === 'manual') await page.dispatchEvent('#printer-info-refresh', 'click');
    await page.waitForFunction('window.finishQuery !== undefined');
    await page.dispatchEvent('#print-btn', 'click');
    await page.evaluate('finishQuery()');
    await page.waitForFunction('window.finishPrint !== undefined');
    expect(await page.evaluate('printerEvents')).toEqual(['connect', 'query', 'query done', 'print']);
    await page.evaluate('finishPrint()');
    await expect(page.locator('#status-message')).toHaveText('Print complete!');
  });
}
