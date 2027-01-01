import { test, expect } from '@playwright/test';
import { waitForAppReady, dismissInfoDialog, screenshot } from './helpers/app';

const CH = '01-getting-started';

test.describe.serial('Getting Started', () => {
  test('app loads successfully', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForAppReady(page);
    await dismissInfoDialog(page);

    await expect(page.locator('#preview-canvas')).toBeVisible();
    await expect(page.locator('#add-text')).toBeVisible();
    await expect(page.locator('#add-image')).toBeVisible();
    await expect(page.locator('#add-barcode')).toBeVisible();
    await expect(page.locator('#add-qr')).toBeVisible();

    await screenshot(page, CH, 1, 'app-loaded');
  });

  test('interface overview', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForAppReady(page);
    await dismissInfoDialog(page);

    await expect(page.locator('#props-panel')).toBeVisible();
    await expect(page.locator('#label-size')).toBeVisible();
    await expect(page.locator('#connect-btn')).toBeVisible();
    await expect(page.locator('#print-btn')).toBeVisible();

    await screenshot(page, CH, 2, 'interface-overview');
  });

  test('appearance themes', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForAppReady(page);
    await dismissInfoDialog(page);

    await page.click('#theme-btn');
    await expect(page.locator('#theme-picker-modal')).toBeVisible();
    await expect(page.locator('.theme-picker-option')).toHaveCount(5);
    await screenshot(page, CH, 3, 'appearance-picker');

    await page.click('[data-theme-id="material-dark"]');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'material-dark');
    await page.click('#theme-picker-close');

    // The choice survives a reload, and the label itself stays white
    await page.reload({ waitUntil: 'networkidle' });
    await waitForAppReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'material-dark');
    await page.click('#add-text');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await screenshot(page, CH, 4, 'dark-theme');

    // A dimmed backdrop, not an opaque accent-coloured one, behind dialogs
    await page.click('#save-btn');
    const backdrop = await page.locator('#save-dialog').evaluate(el => getComputedStyle(el).backgroundColor);
    expect(backdrop).toBe('rgba(0, 0, 0, 0.6)');
  });
});
