import { expect, test } from './unfolded.js';

/** External requests are aborted; only the local app and its own server answer. */
async function localOnly(page: import('@playwright/test').Page): Promise<void> {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
}

test('dragging across the charge gauge sets the starting charge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await localOnly(page);
  await page.goto('/');
  const gauge = page.locator('.soc-gauge');
  await gauge.scrollIntoViewIfNeeded();
  await expect(gauge).toHaveClass(/is-interactive/);
  const value = page.locator('.stepper-value');
  await expect(value).toHaveText('100%');
  const box = (await gauge.boundingBox())!;
  const midY = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.85, midY);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, midY, { steps: 6 });
  await page.mouse.up();
  // The drag drives the real stepper, so the value lands on a 5% step.
  await expect(value).toHaveText('15%');
  await expect(page.locator('.soc-gauge.dragging')).toHaveCount(0);
});
