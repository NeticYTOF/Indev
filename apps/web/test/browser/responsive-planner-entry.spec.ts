import { expect, test } from './unfolded.js';

test('desktop-to-mobile resizing keeps an accessible planner entry', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.goto('/');
  // The road with its signs and go button is always on screen, at any size.
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844], [360, 640], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('complementary', { name: 'Trip planner', exact: true })).toBeVisible();
    for (const name of ['From', 'To']) await expect(page.getByRole('combobox', { name, exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Plan route', exact: true })).toBeInViewport({ ratio: 1 });
  }
});

async function wireDrawer(page: import('@playwright/test').Page): Promise<() => number> {
  let plans = 0;
  await page.route(/^https?:\/\//, async route => { const url = new URL(route.request().url()); await (url.hostname === 'localhost' || url.hostname === '127.0.0.1' ? route.continue() : route.abort()); });
  await page.route('**/api/trips', route => route.fulfill({ json: { trips: [] } }));
  await page.route('**/api/plan', async route => { plans += 1; await route.abort(); });
  await page.route('**/api/geocode*', route => route.fulfill({ json: { hits: [{ name: 'Delhi', label: 'Delhi', lat: 28, lon: 77 }, { name: 'Jaipur', label: 'Jaipur', lat: 26.9, lon: 75.8 }] } }));
  return () => plans;
}

for (const [label, width, startsOpen] of [['mobile', 390, true], ['desktop resize', 1280, false]] as const) {
  test(`saved drawer excludes background planner: ${label}`, async ({ page }) => {
    const planRequests = await wireDrawer(page);
    await page.setViewportSize({ width, height: 844 }); await page.goto('/');
    for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
      await page.getByRole('combobox', { name, exact: true }).fill(query); await page.locator('.suggestions:not(.hidden) .suggestion-item').filter({ hasText: query }).click();
    }
    await page.getByRole('button', { name: 'my trips', exact: true }).click(); if (!startsOpen) await page.setViewportSize({ width: 390, height: 844 });
    const drawer = page.locator('#trips-drawer');
    await Promise.all([expect(drawer).toBeVisible(), expect(page.locator('.trip-row')).toHaveCount(0)]);
    
    await expect(page.locator('#planner-panel')).toHaveJSProperty('inert', true);
    await page.locator('#trips-drawer [data-close]').focus(); for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab'); expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#planner-panel'))), `tab ${i}`).toBe(false);
    }
    const planFocused = await page.locator('.planner-go').evaluate(element => { element.focus(); return document.activeElement === element; }); if (planFocused) await page.keyboard.press('Enter');
    expect(planFocused).toBe(false); expect(planRequests()).toBe(0);
    await page.locator('#trips-drawer [data-close]').focus(); await page.keyboard.press('Escape');
    await Promise.all([expect(drawer).toBeHidden(), expect(page.locator('#trips-button')).toBeFocused()]);
    await expect(page.locator('#planner-panel')).toHaveJSProperty('inert', false);
    await expect(page.getByRole('combobox', { name: 'From', exact: true })).toHaveValue('Delhi');
  });
}
