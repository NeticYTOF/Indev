import { expect, test } from './unfolded.js';

/** No control inside the planner may be clipped by the panel at phone width. */
test('every planner control fits inside the panel on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.goto('/');
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await expect(page.locator('.plan-results')).toBeVisible({ timeout: 30000 });
  const clipped = await page.evaluate(() => {
    const panel = document.querySelector('#planner-panel') as HTMLElement;
    const bounds = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of Array.from(panel.querySelectorAll('a, button, select, input, textarea'))) {
      const box = (el as HTMLElement).getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (el.closest('.book-tabs')) continue; // a row that scrolls sideways
      if (box.right > bounds.right + 1 || box.left < bounds.left - 1) {
        out.push(`${el.tagName} "${(el.textContent ?? '').trim().slice(0, 40)}" right=${Math.round(box.right)} panelRight=${Math.round(bounds.right)}`);
      }
    }
    return out;
  });
  expect(clipped).toEqual([]);
});
