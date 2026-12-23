
import { closeBook, expect, test } from './unfolded.js';

/**
 * The stop card lies over the map's own buttons. They must leave the tab order
 * while it is open and come back when it closes, and asking for another stop
 * must still switch the card.
 */
const plan = {
  id: 'p', createdAt: '2026-01-01T00:00:00Z', startSocPct: 92,
  origin: { label: 'Delhi', lat: 28, lon: 77 }, destination: { label: 'Jaipur', lat: 26, lon: 75 },
  vehicle: { label: 'Tata Harrier EV', catalogId: null, batteryKwh: 75, claimedRangeKm: 627, realWorldRangeKm: 300 },
  status: 'ok', source: 'synthetic', routeDistanceKm: 240, routeDurationMin: 260,
  geometry: [{ lat: 28, lon: 77 }, { lat: 26, lon: 75 }],
  stops: [0, 1].map((i) => ({
    station: { stationId: 100 + i, name: `Charging plaza ${i + 1}`, brand: 'other', lat: 27.5 - i * 0.1, lon: 76.5 - i * 0.1 },
    chainageKm: 80 * (i + 1), legKm: 80, detourKm: 1.2, arriveSocPct: 20, leaveSocPct: 80,
    chargeKwh: 30, pricePerKwh: 21, estPriceInr: 630, chargeTimeMin: 25, arrivalEtaMin: 60 * (i + 1), departureEtaMin: 60 * (i + 1) + 25,
  })),
  stationsSeen: 2, warnings: [],
  totals: { distanceKm: 240, driveTimeMin: 260, totalTimeMin: 310, chargeTimeMin: 50, chargeKwh: 60, estPriceInr: 1260, finalSocPct: 22 },
};

async function openPlan(page: import('@playwright/test').Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/plan', (route) => route.fulfill({ json: { plan } }));
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [] } }));
  await page.goto('/');
  await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await page.locator('.plan-results').waitFor({ timeout: 30000 });
  await page.waitForTimeout(700);
}

const controls = (page: import('@playwright/test').Page) => page.evaluate(() =>
  getComputedStyle(document.querySelector('.maplibregl-control-container') as HTMLElement).visibility);

for (const width of [390, 880, 1280]) {
  test(`the stop card takes the map buttons out of the tab order at ${width}px`, async ({ page }) => {
    await openPlan(page, width);
    await closeBook(page);
    await page.locator('.stop-marker').first().press('Enter');
    await expect(page.locator('.stop-sheet')).toBeVisible();
    await expect.poll(() => controls(page)).toBe('hidden');
    await page.keyboard.press('Escape');
    await expect(page.locator('.stop-sheet')).toBeHidden();
    await expect.poll(() => controls(page)).toBe('visible');
    const locate = page.getByRole('button', { name: 'Find my location' });
    await locate.click({ trial: true, timeout: 5000 });
  });
}

test('desktop: the card stays non-modal and another stop switches it', async ({ page }) => {
  await openPlan(page, 1280);
  await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
  await expect(page.locator('.stop-sheet .ss-title')).toContainText('Charging plaza 1');
  await page.locator('.stop-card').nth(1).getByRole('button', { name: 'Charger details' }).click();
  await expect(page.locator('.stop-sheet .ss-title')).toContainText('Charging plaza 2');
});
