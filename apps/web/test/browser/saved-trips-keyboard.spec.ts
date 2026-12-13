
import { expect, test } from '@playwright/test';

/**
 * The saved-trip drawer is a non-modal side panel. Keyboard users must be able
 * to open it, land on a control inside it, close it with Escape, and get focus
 * back on the button that opened it. Tab must never land on something the
 * drawer hides behind it.
 */
function savedTrip(id: string, name: string) {
  return { id, name, createdAt: '2026-01-03T00:00:00Z',
    origin: { label: 'Delhi', lat: 28.6, lon: 77.2 }, destination: { label: 'Jaipur', lat: 26.9, lon: 75.8 },
    routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
    totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25 }, stations: [] };
}

for (const width of [1280, 390]) {
  test(`saved-trip drawer keyboard path at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route(/^https?:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
      else await route.abort();
    });
    await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: [savedTrip('a', 'Delhi to Jaipur'), savedTrip('b', 'Pune to Goa')] } }));
    await page.goto('/');

    const focus = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return { tag: 'body', inDrawer: false, visible: true, label: '' };
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        inDrawer: !!el.closest('#trips-drawer'),
        visible: box.width > 0 && box.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
        label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30),
      };
    });

    const trigger = page.locator('#trips-button');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#trips-drawer')).toBeVisible();

    const opened = await focus();
    expect(opened.inDrawer).toBe(true);
    expect(opened.label.toLowerCase()).toContain('close');

    const stops: { tag: string; inDrawer: boolean; visible: boolean }[] = [];
    for (let i = 0; i < 18; i += 1) {
      await page.keyboard.press('Tab');
      stops.push(await focus());
    }
    // Nothing the drawer covers may take focus, and the drawer must keep
    // offering its own controls.
    expect(stops.filter((s) => !s.visible)).toEqual([]);
    expect(stops.some((s) => s.inDrawer)).toBe(true);
    // The panel is not modal, so Tab eventually leaves it for the page.
    // It must not, however, land on anything the drawer covers.
    expect(stops.filter((s) => !s.inDrawer && s.tag !== 'body' && !s.visible)).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(page.locator('#trips-drawer')).toBeHidden();

    // Escape pressed while focus is inside the drawer hands focus back to
    // the button that opened it.
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#trips-drawer')).toBeVisible();
    expect((await focus()).inDrawer).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#trips-drawer')).toBeHidden();
    const back = await focus();
    expect(back.label.toLowerCase()).toContain('saved trips');
    expect(back.inDrawer).toBe(false);
  });
}
