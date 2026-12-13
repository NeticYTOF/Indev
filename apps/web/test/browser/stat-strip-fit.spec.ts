
import { expect, test } from '@playwright/test';

/**
 * A six-stop plan shows long totals ("1 h 40 min", "Rs. 2,500"). The strip is
 * three tracks wide in the plan sidebar and two on a phone; in both cases the
 * value must fit inside its cell instead of spilling into the neighbour.
 */
const origin = { label: 'Delhi', lat: 28, lon: 77 };
const destination = { label: 'Jaipur', lat: 26, lon: 75 };

function planWithStops(count: number) {
  const stops = Array.from({ length: count }, (_, i) => ({
    station: { stationId: 100 + i, name: `Charging plaza number ${i + 1}`, brand: 'other', lat: 27.5 - i * 0.1, lon: 76.5 - i * 0.1 },
    chainageKm: 50 * (i + 1), legKm: 50, detourKm: 1.2,
    arriveSocPct: 20, leaveSocPct: 80, chargeKwh: 30, pricePerKwh: 21,
    estPriceInr: 630, chargeTimeMin: 25, arrivalEtaMin: 60 * (i + 1), departureEtaMin: 60 * (i + 1) + 25,
  }));
  return {
    id: 'many-stops', createdAt: '2026-01-01T00:00:00Z', origin, destination,
    vehicle: { label: 'Tata Harrier EV', catalogId: null, batteryKwh: 75, claimedRangeKm: 627, realWorldRangeKm: 300 },
    status: 'ok', source: 'synthetic', routeDistanceKm: 400, routeDurationMin: 500,
    geometry: [{ lat: 28, lon: 77 }, { lat: 27, lon: 76 }, { lat: 26, lon: 75 }],
    stops, stationsSeen: count, warnings: [],
    totals: { distanceKm: 400, driveTimeMin: 400, totalTimeMin: 500, chargeTimeMin: 100, chargeKwh: 120, estPriceInr: 2500, finalSocPct: 15 },
  };
}

for (const width of [390, 900, 1280, 1600]) {
  test(`long stat values stay inside their cell at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route(/^https?:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
      else await route.abort();
    });
    await page.route('**/api/plan', (route) => route.fulfill({ json: { plan: planWithStops(6) } }));
    await page.goto('/');
    for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
      await page.getByRole('combobox', { name, exact: true }).fill(query);
      await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
    }
    await page.getByRole('button', { name: 'Plan route', exact: true }).click();
    await expect(page.locator('.plan-results')).toBeVisible({ timeout: 30000 });
    // An overflowing inline value keeps its rect inside the clipped cell, so
    // the honest signal is the element's own scroll width against its client
    // width: a wider scroll width means the text does not fit.
    const clipped = await page.evaluate(() => {
      const out: string[] = [];
      for (const num of Array.from(document.querySelectorAll('.trip-strip .strip-num')) as HTMLElement[]) {
        if (num.scrollWidth > num.clientWidth + 1) {
          out.push(`${(num.textContent ?? '').trim()} scroll=${num.scrollWidth} client=${num.clientWidth}`);
        }
      }
      return out;
    });
    expect(clipped).toEqual([]);
  });
}
