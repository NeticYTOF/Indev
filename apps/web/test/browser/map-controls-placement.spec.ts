
import { expect, test } from './unfolded.js';

/**
 * The locate and zoom controls stand at the map's bottom-right, above the road
 * strip, where neither the mouse nor the eye may find them covered.
 */
for (const width of [768, 900, 1280]) {
  test(`map controls stand clear of the road at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route(/^https?:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
      else await route.abort();
    });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1200);

    const result = await page.evaluate(() => {
      const panel = document.querySelector('#planner-panel') as HTMLElement;
      const roadTop = panel.getBoundingClientRect().top;
      const rows: { label: string; bottom: number; reachable: boolean }[] = [];
      for (const selector of ['[aria-label="Find my location"]', 'button[aria-label="Zoom in"]', 'button[aria-label="Zoom out"]']) {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (!el) continue;
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null;
        rows.push({
          label: el.getAttribute('aria-label') ?? selector,
          bottom: Math.round(box.bottom),
          reachable: top === el || el.contains(top),
        });
      }
      return { roadTop: Math.round(roadTop), rows };
    });

    expect(result.rows.length).toBe(3);
    for (const row of result.rows) {
      expect(row.bottom, `${row.label} ends above the road`).toBeLessThanOrEqual(result.roadTop);
      expect(row.reachable, `${row.label} is not covered`).toBe(true);
    }
  });
}


/**
 * The compare workspace covers the map. While it is open the map must leave the
 * tab order, or keyboard users land on three zoom controls and a canvas they
 * cannot see, and it must come back when they leave.
 */
function trip(id: string, name: string) {
  return { id, name, createdAt: '2026-01-03T00:00:00Z',
    origin: { label: 'Delhi', lat: 28.6, lon: 77.2 }, destination: { label: 'Jaipur', lat: 26.9, lon: 75.8 },
    routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
    totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25, distanceKm: 280 }, stations: [] };
}

test('compare mode takes the covered map out of the tab order', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [trip('a', 'Delhi to Jaipur'), trip('b', 'Pune to Goa')] } }));
  await page.goto('/');
  await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(800);

  const controlsVisibility = () => page.evaluate(() => {
    const container = document.querySelector('.maplibregl-control-container') as HTMLElement;
    return getComputedStyle(container).visibility;
  });
  expect(await controlsVisibility()).toBe('visible');

  await page.locator('#trips-button').click();
  await page.waitForTimeout(400);
  const toggles = page.locator('.trip-row [data-compare-toggle]');
  await toggles.nth(0).click();
  await toggles.nth(1).click();
  await page.locator('[data-compare-selected]').click();
  await page.locator('[data-trip-compare]').waitFor();
  await page.waitForTimeout(600);

  const inCompare = await page.evaluate(() => {
    const map = document.getElementById('map') as (HTMLElement & { inert: boolean }) | null;
    return { inert: map?.inert === true, controls: getComputedStyle(document.querySelector('.maplibregl-control-container') as HTMLElement).visibility };
  });
  expect(inCompare.inert, 'map is inert while comparing').toBe(true);
  expect(inCompare.controls).toBe('hidden');

  // nothing covered may take focus while the compare workspace is open
  await page.locator('[data-trip-compare] button').first().focus();
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const covered = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return false;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return false;
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null;
      return !(top === el || el.contains(top));
    });
    expect(covered, 'focus must not land on something the compare view covers').toBe(false);
  }

  await page.locator('[data-compare-back]').click();
  await expect(page.locator('#trips-drawer')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => {
    const map = document.getElementById('map') as (HTMLElement & { inert: boolean }) | null;
    const zoom = document.querySelector('button[aria-label="Zoom in"]') as HTMLElement | null;
    const box = zoom?.getBoundingClientRect();
    const top = box ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null : null;
    return {
      inert: map?.inert === true,
      controls: getComputedStyle(document.querySelector('.maplibregl-control-container') as HTMLElement).visibility,
      zoomReachable: zoom ? top === zoom || zoom.contains(top) : false,
    };
  });
  expect(after.inert, 'map is usable again after leaving compare').toBe(false);
  expect(after.controls).toBe('visible');
  expect(after.zoomReachable, 'zoom control is clickable again').toBe(true);
});


/**
 * The map is inert while comparing, so every way out of the compare workspace
 * has to hand it back. A path that forgets would leave the map dead for the
 * rest of the session.
 */
test('every way out of compare mode hands the map back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [trip('a', 'Delhi to Jaipur'), trip('b', 'Pune to Goa')] } }));
  await page.goto('/');
  await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(800);

  const mapState = () => page.evaluate(() => {
    const map = document.getElementById('map') as (HTMLElement & { inert: boolean }) | null;
    return {
      inert: map?.inert === true,
      controls: getComputedStyle(document.querySelector('.maplibregl-control-container') as HTMLElement).visibility,
    };
  });

  const openCompare = async () => {
    await page.locator('#trips-button').click();
    await page.waitForTimeout(400);
    const toggles = page.locator('.trip-row [data-compare-toggle]');
    await toggles.nth(0).click();
    await toggles.nth(1).click();
    await page.locator('[data-compare-selected]').click();
    await page.locator('[data-trip-compare]').waitFor();
    await page.waitForTimeout(400);
  };

  for (const exit of ['escape', 'clear', 'remove'] as const) {
    await page.reload();
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(600);
    await openCompare();
    expect((await mapState()).inert, `map inert while comparing (${exit} case)`).toBe(true);
    if (exit === 'escape') await page.keyboard.press('Escape');
    if (exit === 'clear') await page.locator('[data-compare-clear]').click();
    if (exit === 'remove') await page.locator('[data-compare-remove]').first().click();
    // Every way out lands back in the saved trips; leave those as well.
    await expect(page.locator('#trips-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const after = await mapState();
    expect(after.inert, `map is usable again after ${exit}`).toBe(false);
    expect(after.controls, `controls are visible again after ${exit}`).toBe('visible');
  }
});

/**
 * The saved-trips drawer lies over the map's bottom-right controls at every
 * width. They must leave the tab order while it is open and come back after.
 */
test('the saved-trips drawer takes the controls it covers out of the tab order', async ({ page }) => {
  const drawerTrip = (id: string, name: string) => ({
    id, name, createdAt: '2026-01-03T00:00:00Z',
    origin: { label: 'Delhi', lat: 28.6, lon: 77.2 }, destination: { label: 'Jaipur', lat: 26.9, lon: 75.8 },
    routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
    totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25, distanceKm: 280 }, stations: [],
  });
  const controlState = () => page.evaluate(() => {
    const container = document.querySelector('.maplibregl-control-container') as HTMLElement;
    const zoom = document.querySelector('button[aria-label="Zoom in"]') as HTMLElement;
    const box = zoom.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null;
    return { visibility: getComputedStyle(container).visibility, reachable: top === zoom || zoom.contains(top) };
  });

  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [drawerTrip('a', 'Delhi to Jaipur'), drawerTrip('b', 'Pune to Goa')] } }));

  for (const width of [768, 1000, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('#place-options-origin-input')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(500);
    expect((await controlState()).visibility).toBe('visible');
    await page.locator('#trips-button').click();
    await expect.poll(async () => (await controlState()).visibility, { message: `covered at ${width}px` }).toBe('hidden');
    await page.keyboard.press('Escape');
    await expect.poll(controlState).toEqual({ visibility: 'visible', reachable: true });
  }
});
