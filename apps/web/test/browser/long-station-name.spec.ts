import { expect, test } from './unfolded.js';

// These walk several widths and a full plan flow each, which is over the 30s
// default once the suite runs with parallel workers.
test.setTimeout(60_000);

/**
 * A station name is how a reader tells one charger from another, so it must
 * wrap instead of clipping. The name below is a single unbroken token longer
 * than the panel, which is the case that used to run past the box and get cut
 * off with no ellipsis and no second line.
 */
const unbroken = 'Chargingplazawithanextremelylongunbrokenstationnamehere';

const plan = {
  id: 'p', createdAt: '2026-01-01T00:00:00Z', startSocPct: 92,
  origin: { label: 'Delhi', lat: 28, lon: 77 }, destination: { label: 'Jaipur', lat: 26, lon: 75 },
  vehicle: { label: 'Tata Harrier EV', catalogId: null, batteryKwh: 75, claimedRangeKm: 627, realWorldRangeKm: 300 },
  status: 'ok', source: 'synthetic', routeDistanceKm: 240, routeDurationMin: 260,
  geometry: [{ lat: 28, lon: 77 }, { lat: 26, lon: 75 }],
  stops: [0, 1].map((i) => ({
    station: { stationId: 100 + i, name: unbroken, brand: 'other', lat: 27.5 - i * 0.1, lon: 76.5 - i * 0.1 },
    chainageKm: 80 * (i + 1), legKm: 80, detourKm: 1.2, arriveSocPct: 20, leaveSocPct: 80,
    chargeKwh: 30, pricePerKwh: 21, estPriceInr: 630, chargeTimeMin: 25, arrivalEtaMin: 60 * (i + 1), departureEtaMin: 60 * (i + 1) + 25,
  })),
  stationsSeen: 2, warnings: [],
  totals: { distanceKm: 240, driveTimeMin: 260, totalTimeMin: 310, chargeTimeMin: 50, chargeKwh: 60, estPriceInr: 1260, finalSocPct: 22 },
};

/** Content width against box width for one element, so clipping shows up as a number. */
const boxFit = (page: import('@playwright/test').Page, selector: string) => page.evaluate((sel) => {
  const element = document.querySelector(sel) as HTMLElement | null;
  if (!element) return null;
  return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, text: (element.textContent ?? '').trim() };
}, selector);

test('an unbroken station name wraps instead of clipping at 390 and 1000', async ({ page }) => {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/plan', (route) => route.fulfill({ json: { plan } }));
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [] } }));

  for (const width of [390, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
      await page.getByRole('combobox', { name, exact: true }).click();
      await page.getByRole('combobox', { name, exact: true }).fill(query);
      await page.waitForTimeout(450);
      await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click({ timeout: 15000 });
    }
    await page.getByRole('button', { name: 'Plan route', exact: true }).click();
    await page.locator('.plan-results').waitFor({ timeout: 30000 });
    await page.waitForTimeout(800);

    const cardName = await boxFit(page, '.stop-name');
    expect(cardName, `the plan card name exists at ${width}px`).not.toBeNull();
    expect(cardName!.text).toBe(unbroken);
    expect(cardName!.scrollWidth, `the plan card name fits its box at ${width}px`).toBeLessThanOrEqual(cardName!.clientWidth + 1);

    const legs = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.stop-card')).map((card) => {
      const leg = card.querySelector<HTMLElement>('.stop-leg');
      const cardBox = card.getBoundingClientRect();
      const legBox = leg ? leg.getBoundingClientRect() : null;
      return {
        inside: legBox ? legBox.right <= cardBox.right + 1 : true,
        fits: leg ? leg.scrollWidth <= leg.clientWidth + 1 : true,
        text: leg ? (leg.textContent ?? '').trim() : '',
      };
    }));
    for (const leg of legs) {
      expect(leg.inside, `the leg line stays inside its card at ${width}px`).toBe(true);
      expect(leg.fits, `the leg line wraps inside its box at ${width}px`).toBe(true);
    }
    // Later cards name the stop they came from, which is the line that used to
    // run past the card edge when that name was one long token.
    expect(legs.some((leg) => leg.text.includes(unbroken)), `a leg line carries the station name at ${width}px`).toBe(true);

    await page.locator('.stop-card').first().getByRole('button', { name: 'Charger details' }).click();
    await page.locator('.stop-sheet').waitFor();
    await page.waitForTimeout(700);

    const sheetTitle = await boxFit(page, '.ss-title');
    expect(sheetTitle, `the stop sheet title exists at ${width}px`).not.toBeNull();
    expect(sheetTitle!.text).toBe(`1. ${unbroken}`);
    expect(sheetTitle!.scrollWidth, `the stop sheet title wraps inside its box at ${width}px`).toBeLessThanOrEqual(sheetTitle!.clientWidth + 1);

    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
});

/**
 * The saved-trip header names the same places in a display size, and it used
 * to cut them off at the panel edge. It must wrap for the same reason.
 */
test('a saved trip header wraps an unbroken place name at 390 and 1000', async ({ page }) => {
  const savedTrip = {
    id: 'a', name: unbroken, createdAt: '2026-01-03T00:00:00Z',
    origin: { label: unbroken, lat: 28.6, lon: 77.2 }, destination: { label: unbroken, lat: 26.9, lon: 75.8 },
    routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
    totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25, distanceKm: 280 }, stations: [],
  };
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [savedTrip] } }));

  for (const width of [390, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('#trips-button').click();
    await page.waitForTimeout(600);
    await page.locator('.trip-row').first().getByRole('button', { name: /Open/i }).first().click();
    await page.waitForTimeout(900);

    const route = await page.evaluate(() => {
      const head = document.querySelector('.plan-head') as HTMLElement | null;
      const route = document.querySelector('.plan-route') as HTMLElement | null;
      if (!head || !route) return null;
      const headBox = head.getBoundingClientRect();
      const children = Array.from(route.querySelectorAll<HTMLElement>('.origin, .destination')).map((el) => ({
        text: (el.textContent ?? '').trim(),
        right: el.getBoundingClientRect().right,
      }));
      return { headRight: headBox.right, routeFits: route.scrollWidth <= route.clientWidth + 1, children };
    });
    expect(route, `the plan header exists at ${width}px`).not.toBeNull();
    expect(route!.routeFits, `the place names wrap inside the header at ${width}px`).toBe(true);
    for (const child of route!.children) {
      expect(child.text, `the header names the place at ${width}px`).toBe(unbroken);
      expect(child.right, `the name stays inside the header at ${width}px`).toBeLessThanOrEqual(route!.headRight + 1);
    }
  }
});
