
import { expect, test } from '@playwright/test';

/**
 * On a phone the stop sheet covers the map's bottom-left controls. They must
 * leave the tab order while it is open, and come back when it closes. On a
 * desktop the sheet is a side panel, the controls stay usable, and clicking a
 * different stop card must still switch the sheet.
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

const controlState = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const container = document.querySelector('.maplibregl-control-container') as HTMLElement;
  const zoom = document.querySelector('button[aria-label="Zoom in"]') as HTMLElement;
  const box = zoom.getBoundingClientRect();
  const sheet = document.querySelector('.stop-sheet') as HTMLElement | null;
  const sheetBox = sheet && !sheet.hidden ? sheet.getBoundingClientRect() : null;
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null;
  return {
    visibility: getComputedStyle(container).visibility,
    fullyCoveredBySheet: sheetBox
      ? box.left >= sheetBox.left && box.right <= sheetBox.right && box.top >= sheetBox.top && box.bottom <= sheetBox.bottom
      : false,
    reachable: top === zoom || zoom.contains(top),
  };
});

test('phone: the sheet takes the covered map controls out of the tab order', async ({ page }) => {
  await openPlan(page, 390);
  await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
  await page.locator('.stop-sheet').waitFor();
  await page.waitForTimeout(600);

  const open = await controlState(page);
  expect(open.fullyCoveredBySheet, 'the sheet covers the controls before we hide them').toBe(true);
  expect(open.visibility).toBe('hidden');

  await page.keyboard.press('Escape');
  await expect(page.locator('.stop-sheet')).toBeHidden();
  const closed = await controlState(page);
  expect(closed.visibility).toBe('visible');
  await page.locator('button[aria-label="Zoom in"]').click({ timeout: 5000 });
  expect((await controlState(page)).reachable).toBe(true);
});

/**
 * The planner sheet is itself a bottom sheet on a phone and covers the same
 * controls. They must leave the tab order while it is open and come back when
 * it is dismissed, since dismissing it gives the whole map back.
 */
test('phone: the planner sheet takes the covered controls out of the tab order', async ({ page }) => {
  await openPlan(page, 390);
  const open = await controlState(page);
  expect(open.visibility, 'covered by the open planner sheet').toBe('hidden');
  expect(open.reachable).toBe(false);

  await page.locator('.sheet-dismiss').click();
  await page.waitForTimeout(900);
  const dismissed = await controlState(page);
  expect(dismissed.visibility, 'the map is back when the sheet is dismissed').toBe('visible');
  expect(dismissed.reachable).toBe(true);

  await page.locator('#sheet-open').click();
  await page.waitForTimeout(900);
  const reopened = await controlState(page);
  expect(reopened.visibility, 'covered again once the sheet returns').toBe('hidden');
});

test('phone: resizing with the sheet open keeps the rule in step', async ({ page }) => {
  await openPlan(page, 390);
  await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
  await page.locator('.stop-sheet').waitFor();
  await page.waitForTimeout(500);
  expect((await controlState(page)).visibility).toBe('hidden');

  // tablet: the sheet is a side panel here, but its left edge still reaches
  // the control column, so the controls stay out of the tab order.
  await page.setViewportSize({ width: 880, height: 900 });
  await page.waitForTimeout(700);
  const mid = await controlState(page);
  expect(mid.visibility, 'covered by the side panel at 880px').toBe('hidden');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(700);
  const wide = await controlState(page);
  expect(wide.visibility).toBe('visible');
  expect(wide.reachable).toBe(true);

  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(700);
  expect((await controlState(page)).visibility).toBe('hidden');
});

test('desktop: the sheet stays non-modal and cross-stop clicks still work', async ({ page }) => {
  await openPlan(page, 1280);
  await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
  await page.locator('.stop-sheet').waitFor();
  await page.waitForTimeout(600);
  const first = await page.locator('.stop-sheet .ss-title').textContent();
  expect((await controlState(page)).visibility).toBe('visible');

  await page.locator('.stop-card').nth(1).getByRole('button', { name: 'Charger details' }).click();
  await page.waitForTimeout(600);
  const second = await page.locator('.stop-sheet .ss-title').textContent();
  expect(second).not.toBe(first);
  expect((await controlState(page)).visibility).toBe('visible');
});
