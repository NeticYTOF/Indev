import { expect, test } from './unfolded.js';
import type { Page } from '@playwright/test';

async function pickRoute(page: Page): Promise<void> {
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']]) {
    await page.getByRole('combobox', { name, exact: true }).fill(query!);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
}

async function plan(page: Page): Promise<void> {
  const complete = page.waitForResponse('**/api/plan');
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  expect((await complete).ok()).toBe(true);
  await expect(page.locator('.plan-results')).toBeVisible();
  await expect(page.locator('.plan-results')).toContainText('Mock plan');
  await expect(page.locator('.error-box')).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
test(`completed synthetic plan remains usable without map style at ${viewport.width}px`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await page.goto('/');
  await pickRoute(page);
  await plan(page);
  await page.locator('.plan-results').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('offline-map-plan.png') });
});
}

test('a trip draws before the world arrives, and only the latest one stays', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('https://tiles.openfreemap.org/planet', async (route) => {
    await held;
    await route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/none/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 } });
  });
  await page.goto('/');
  await pickRoute(page);
  await plan(page);
  await expect(page.locator('.pin-origin')).toHaveAttribute('aria-label', /Delhi/);
  await page.locator('[data-change]').click();
  await page.getByRole('button', { name: 'Swap origin and destination', exact: true }).click();
  await plan(page);
  release();
  await expect(page.locator('.pin-origin')).toHaveCount(1);
  await expect(page.locator('.pin-origin')).toHaveAttribute('aria-label', /Jaipur/);
  await expect(page.locator('.pin-destination')).toHaveCount(1);
  await expect(page.locator('.pin-destination')).toHaveAttribute('aria-label', /Delhi/);
  await expect(page.locator('.error-box')).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('latest-route.png') });
});
