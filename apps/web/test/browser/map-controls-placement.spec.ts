
import { expect, test } from '@playwright/test';

/**
 * The locate and zoom controls sit at the map's bottom-left. From 721px up the
 * planner panel covers that corner, so the controls must be offset clear of it:
 * MapLibre's own stylesheet loads after ours and would otherwise leave them
 * stacked under the panel, visible to neither the mouse nor the eye while still
 * holding a place in the tab order.
 */
for (const width of [768, 900, 1280]) {
  test(`map controls clear the planner panel at ${width}px`, async ({ page }) => {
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
      const panelRight = panel.getBoundingClientRect().right;
      const rows: { label: string; left: number; reachable: boolean }[] = [];
      for (const selector of ['[aria-label="Find my location"]', 'button[aria-label="Zoom in"]', 'button[aria-label="Zoom out"]']) {
        const el = document.querySelector(selector) as HTMLElement | null;
        if (!el) continue;
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) as HTMLElement | null;
        rows.push({
          label: el.getAttribute('aria-label') ?? selector,
          left: Math.round(box.left),
          reachable: top === el || el.contains(top),
        });
      }
      return { panelRight: Math.round(panelRight), rows };
    });

    expect(result.rows.length).toBe(3);
    for (const row of result.rows) {
      expect(row.left, `${row.label} starts right of the panel`).toBeGreaterThanOrEqual(result.panelRight);
      expect(row.reachable, `${row.label} is not covered by the panel`).toBe(true);
    }
  });
}
