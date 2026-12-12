import { expect, test } from '@playwright/test';

/** External requests are aborted; only the local app and its own server answer. */
async function localOnly(page: import('@playwright/test').Page): Promise<void> {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
}

test('dragging the sheet header down closes the planner on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await localOnly(page);
  await page.goto('/');
  const panel = page.locator('#planner-panel');
  const openFab = page.locator('#sheet-open');
  await expect(panel).toBeVisible();
  await expect(openFab).toBeHidden();
  const header = panel.locator('.sheet-header');
  await header.scrollIntoViewIfNeeded();
  const box = (await header.boundingBox())!;
  const centreX = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  await page.mouse.move(centreX, centreY);
  await page.mouse.down();
  await page.mouse.move(centreX, centreY + 150, { steps: 8 });
  await page.mouse.up();
  // The drag is a shortcut for the real dismiss button, so the sheet closes
  // the same way it does from the button: the planner hides and the reopen
  // control appears.
  await expect(openFab).toBeVisible();
  await expect(page.locator('.sheet-dragging')).toHaveCount(0);
});

test('a short drag on the sheet header leaves the planner open', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await localOnly(page);
  await page.goto('/');
  const panel = page.locator('#planner-panel');
  const header = panel.locator('.sheet-header');
  await header.scrollIntoViewIfNeeded();
  const box = (await header.boundingBox())!;
  const centreX = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  await page.mouse.move(centreX, centreY);
  await page.mouse.down();
  await page.mouse.move(centreX, centreY + 40, { steps: 4 });
  await page.mouse.up();
  // Under the 90px threshold the sheet springs back and stays open.
  await expect(page.locator('#sheet-open')).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(page.locator('.sheet-dragging')).toHaveCount(0);
});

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
