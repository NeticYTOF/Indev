import { expect, test } from '@playwright/test';

/**
 * A generic (non not_determined) planning failure must never echo the
 * server's raw string into the page: an upstream error can carry request
 * data or a credential. The fixed message stays; the secret must not
 * appear anywhere in the rendered DOM, collapsed or not.
 */
test('a generic failure never renders the server string', async ({ page }) => {
  const secret = 'SYNTHETIC-SECRET-12345';
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, mock: true, ai: false, chargersSeen: 0 } }));
  await page.route('**/api/plan', (route) => route.fulfill({
    status: 500,
    json: { error: `upstream exploded token=${secret}` },
  }));

  await page.goto('/');
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.locator('.planner-go').click();

  const box = page.locator('.error-box');
  await expect(box).toBeVisible();
  await expect(box.locator('.error-title')).toContainText('The planner could not finish this run');
  await expect(box).toContainText('Nothing was saved and no plan was made.');
  await expect(box.locator('details, .error-more, .error-raw')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(secret);
  await expect(page.locator('body')).not.toContainText('upstream exploded');
});

/**
 * The saved-trips drawer follows the same rule: a failed list fetch must not
 * echo the server's string into the page, because it can carry request data
 * or a credential. The fixed message says what happened and what to do.
 */
test('a failed trips fetch never renders the server string', async ({ page }) => {
  const secret = 'SYNTHETIC-TRIPS-SECRET-67890';
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, mock: true, ai: false, chargersSeen: 0 } }));
  await page.route('**/api/trips', (route) => route.fulfill({
    status: 500,
    json: { error: `upstream exploded token=${secret}` },
  }));

  await page.goto('/');
  await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
  await page.locator('#trips-button').click();
  const drawer = page.locator('#trips-drawer');
  await expect(drawer).toContainText('Saved trips could not be loaded.');
  await expect(drawer).toContainText('Could not load trips.');
  await expect(page.locator('body')).not.toContainText(secret);
  await expect(page.locator('body')).not.toContainText('upstream exploded');
});

/**
 * Saving a trip can fail too, and the toast is just as visible as the drawer.
 * The server's string must not reach it.
 */
test('a failed trip save never renders the server string', async ({ page }) => {
  const secret = 'SYNTHETIC-SAVE-SECRET-24680';
  const plan = {
    id: 'p', createdAt: '2026-01-01T00:00:00Z', startSocPct: 92,
    origin: { label: 'Delhi', lat: 28, lon: 77 }, destination: { label: 'Jaipur', lat: 26, lon: 75 },
    vehicle: { label: 'Tata Harrier EV', catalogId: null, batteryKwh: 75, claimedRangeKm: 627, realWorldRangeKm: 300 },
    status: 'ok', source: 'synthetic', routeDistanceKm: 240, routeDurationMin: 260,
    geometry: [{ lat: 28, lon: 77 }, { lat: 26, lon: 75 }],
    stops: [],
    stationsSeen: 0, warnings: [],
    totals: { distanceKm: 240, driveTimeMin: 260, totalTimeMin: 310, chargeTimeMin: 0, chargeKwh: 0, estPriceInr: 0, finalSocPct: 22 },
  };
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, mock: true, ai: false, chargersSeen: 0 } }));
  await page.route('**/api/plan', (route) => route.fulfill({ json: { plan } }));
  await page.route('**/api/trips', (route) => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 500, json: { error: `save exploded token=${secret}` } });
    return route.fulfill({ json: { trips: [] } });
  });

  await page.goto('/');
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.locator('.planner-go').click();
  await page.locator('.plan-results').waitFor({ timeout: 30000 });
  await page.locator('.plan-results [data-save]').click();

  await expect(page.locator('#toast-root')).toContainText('Could not save this trip.');
  await expect(page.locator('body')).not.toContainText(secret);
  await expect(page.locator('body')).not.toContainText('save exploded');
});
