import { test, expect } from '@playwright/test';
import { waitForAppReady, dismissInfoDialog, deselectAll, screenshot } from './helpers/app';
import path from 'path';

const CH = '02-adding-elements';

test.describe.serial('Adding Elements', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForAppReady(page);
    await dismissInfoDialog(page);
  });

  test('add text element', async ({ page }) => {
    await page.click('#add-text');
    await page.waitForTimeout(200);
    // Dismiss inline editor
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    await expect(page.locator('#props-text')).toBeVisible();
    const content = await page.locator('#prop-text-content').inputValue();
    expect(content).toContain('Text');

    await screenshot(page, CH, 1, 'text-element-added');
  });

  test('add barcode element', async ({ page }) => {
    await page.click('#add-barcode');
    await page.waitForTimeout(300);

    await expect(page.locator('#props-barcode')).toBeVisible();
    const data = await page.locator('#prop-barcode-data').inputValue();
    expect(data).toBeTruthy();

    await screenshot(page, CH, 2, 'barcode-element-added');
  });

  test('add QR code element', async ({ page }) => {
    await page.click('#add-qr');
    await page.waitForTimeout(300);

    await expect(page.locator('#props-qr')).toBeVisible();
    const data = await page.locator('#prop-qr-data').inputValue();
    expect(data).toContain('http');

    await screenshot(page, CH, 3, 'qr-element-added');
  });

  test('add shape element', async ({ page }) => {
    await page.click('#add-shape-btn');
    await expect(page.locator('#shape-picker-modal')).toBeVisible();
    await screenshot(page, CH, 4, 'shape-picker-modal');

    await page.click('button[data-shape="rectangle"]');
    await page.waitForTimeout(300);

    await expect(page.locator('#props-shape')).toBeVisible();

    await screenshot(page, CH, 5, 'rectangle-element-added');
  });

  test('add image element', async ({ page }) => {
    const fixtureImage = path.join(__dirname, 'fixtures', 'sample-image.png');
    await page.locator('#image-file-input').setInputFiles(fixtureImage);
    await page.waitForTimeout(500);

    await expect(page.locator('#props-image')).toBeVisible();

    await screenshot(page, CH, 6, 'image-element-added');
  });

  test('canvas with multiple elements', async ({ page }) => {
    await page.click('#add-text');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await deselectAll(page);

    await page.click('#add-barcode');
    await page.waitForTimeout(300);
    await deselectAll(page);

    await page.click('#add-qr');
    await page.waitForTimeout(300);
    await deselectAll(page);

    await page.click('#add-shape-btn');
    await page.click('button[data-shape="rectangle"]');
    await page.waitForTimeout(300);

    await screenshot(page, CH, 7, 'all-elements-on-canvas');

    // Layers list: top-most element first, with move up/down arrows
    await page.click('#elements-btn');
    await expect(page.locator('#elements-dropdown')).toBeVisible();
    const rows = page.locator('#elements-list .element-list-row');
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText('Rectangle');
    await screenshot(page, CH, 12, 'layers-list');

    await rows.first().locator('.layer-move-down').click();
    await expect(rows.nth(1)).toContainText('Rectangle');
    await expect(page.locator('#elements-dropdown')).toBeVisible();
  });

  test('add symbol element', async ({ page }) => {
    await page.click('#symbol-btn');
    await expect(page.locator('#symbol-picker-modal')).toBeVisible();
    await screenshot(page, CH, 8, 'symbol-picker');

    await page.click('button[data-symbol="warning"]');
    await page.waitForTimeout(300);

    await expect(page.locator('#symbol-picker-modal')).toBeHidden();
    await expect(page.locator('#props-image')).toBeVisible();
    await expect(page.locator('#status-message')).toHaveText('Warning symbol added');
  });

  test('add ornament element', async ({ page }) => {
    await page.click('#ornament-btn');
    await expect(page.locator('#ornament-picker-modal')).toBeVisible();
    await screenshot(page, CH, 9, 'ornament-picker');

    // Escape closes the picker without adding anything
    await page.keyboard.press('Escape');
    await expect(page.locator('#ornament-picker-modal')).toBeHidden();

    await page.click('#ornament-btn');
    await page.click('button[data-ornament="vine"]');
    await page.waitForTimeout(300);

    await expect(page.locator('#props-image')).toBeVisible();
    await expect(page.locator('#status-message')).toHaveText('Vine ornament added');
  });

  test('split label into a grid', async ({ page }) => {
    await page.click('#grid-btn');
    await expect(page.locator('#grid-dialog')).toBeVisible();
    await page.locator('#grid-rows').fill('2');
    await page.locator('#grid-cols').fill('3');
    await page.locator('#grid-gap').fill('2');

    // 40x30mm label, 2 rows x 3 columns, 2mm gaps -> six equal 12x14mm pieces
    await expect(page.locator('#grid-preview-note')).toHaveText('6 pieces, each about 12.0 × 14.0 mm');
    await screenshot(page, CH, 10, 'grid-dialog');

    await page.click('#grid-dialog-apply');
    await page.waitForTimeout(300);

    await expect(page.locator('#grid-dialog')).toBeHidden();
    await expect(page.locator('#status-message')).toHaveText('Added 6 grid lines (2×3)');
    await deselectAll(page);
    await screenshot(page, CH, 11, 'grid-lines-added');
  });
});
