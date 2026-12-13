import { expect, test } from '@playwright/test';

/** Plan a synthetic trip on the mock stack and return once results are up. */
async function planTrip(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']]) {
    await page.getByRole('combobox', { name, exact: true }).fill(query!);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await expect(page.locator('.plan-results')).toBeVisible();
}

test('the battery chart scrub hint describes a touch and pointer gesture, not hover', async ({ page }) => {
  await planTrip(page);
  const sub = page.locator('.cc-sub').first();
  await expect(sub).toBeVisible();
  await expect(sub).toContainText('Drag across the chart to scrub');
  await expect(sub).not.toContainText('Hover');
});
