import { expect, test } from './unfolded.js';

// These walk several widths and a full plan flow each, which is over the 30s
// default once the suite runs with parallel workers.
test.setTimeout(60_000);

/**
 * One invariant, every overlay: if a map control's centre is covered by
 * something else, the control column must be out of the tab order. Each
 * overlay that reaches the controls has its own rule and its own measured
 * width, so this spec walks the states that reach them and checks the
 * invariant rather than trusting the rules to stay in step.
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

const trip = (id: string, name: string) => ({
  id, name, createdAt: '2026-01-03T00:00:00Z',
  origin: { label: 'Delhi', lat: 28.6, lon: 77.2 }, destination: { label: 'Jaipur', lat: 26.9, lon: 75.8 },
  routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
  totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25, distanceKm: 280 }, stations: [],
});

/** Names of the controls whose centre is covered, plus the column's visibility. */
const controlCoverage = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const container = document.querySelector('.maplibregl-control-container') as HTMLElement;
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('.maplibregl-control-container button'));
  const covered = buttons.filter((button) => {
    const box = button.getBoundingClientRect();
    if (box.width === 0) return false; // not drawn at this size
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (x < 0 || y < 0 || x > innerWidth - 1 || y > innerHeight - 1) return false;
    const top = document.elementFromPoint(x, y) as HTMLElement | null;
    return !(top && (top === button || button.contains(top) || top.contains(button)));
  }).map((button) => button.getAttribute('aria-label') ?? 'unnamed control');
  return { visibility: getComputedStyle(container).visibility, covered };
});

async function mockApi(page: import('@playwright/test').Page, trips: unknown[] = []): Promise<void> {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/plan', (route) => route.fulfill({ json: { plan } }));
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips } }));
}

async function planRoute(page: import('@playwright/test').Page): Promise<void> {
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).click();
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.waitForTimeout(450);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click({ timeout: 15000 });
  }
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await page.locator('.plan-results').waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
}

function expectInvariant(state: { visibility: string; covered: string[] }, label: string): void {
  if (state.covered.length > 0) {
    expect(state.visibility, `${label} covers ${state.covered.join(', ')}, so the column must leave the tab order`).toBe('hidden');
  }
}

test('the planner sheet leaves the controls it covers out of the tab order', async ({ page }) => {
  for (const width of [390, 720]) {
    await mockApi(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    expectInvariant(await controlCoverage(page), `planner sheet at ${width}px`);
    await page.unrouteAll();
  }
});

test('the stop sheet leaves the controls it covers out of the tab order', async ({ page }) => {
  for (const width of [390, 880]) {
    await mockApi(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await planRoute(page);
    await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
    await page.locator('.stop-sheet').waitFor();
    await page.waitForTimeout(700);
    expectInvariant(await controlCoverage(page), `stop sheet at ${width}px`);
    await page.unrouteAll();
  }
});

test('the saved-trips drawer leaves the controls it covers out of the tab order', async ({ page }) => {
  for (const width of [390, 880, 1000]) {
    await mockApi(page, [trip('a', 'Delhi to Jaipur'), trip('b', 'Pune to Goa')]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('#trips-button').click();
    await page.waitForTimeout(700);
    expectInvariant(await controlCoverage(page), `saved-trips drawer at ${width}px`);
    await page.unrouteAll();
  }
});

test('the compare workspace leaves the controls it covers out of the tab order', async ({ page }) => {
  for (const width of [390, 1280]) {
    await mockApi(page, [trip('a', 'Delhi to Jaipur'), trip('b', 'Pune to Goa')]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('#trips-button').click();
    await page.waitForTimeout(600);
    const toggles = page.locator('.trip-row [data-compare-toggle]');
    await toggles.nth(0).click();
    await toggles.nth(1).click();
    await page.locator('[data-compare-selected]').click();
    await page.locator('[data-trip-compare]').waitFor();
    await page.waitForTimeout(700);
    expectInvariant(await controlCoverage(page), `compare workspace at ${width}px`);
    await page.unrouteAll();
  }
});

test('an opened saved trip leaves the controls it covers out of the tab order', async ({ page }) => {
  for (const width of [390, 1000]) {
    await mockApi(page, [trip('a', 'Delhi to Jaipur'), trip('b', 'Pune to Goa')]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('#trips-button').click();
    await page.waitForTimeout(600);
    await page.locator('.trip-row').first().getByRole('button', { name: /Open/i }).first().click();
    await page.waitForTimeout(900);
    expectInvariant(await controlCoverage(page), `opened saved trip at ${width}px`);
    await page.unrouteAll();
  }
});
