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

test('a synthetic station never claims its status was fetched', async ({ page }) => {
  await planTrip(page);
  const meta = page.locator('.stop-card').first().locator('.meta.fetched');
  await expect(meta).toBeVisible();
  // The plan is labelled mock; the status line must not claim a live fetch.
  await expect(meta).toContainText('Sample status generated');
  await expect(meta).not.toContainText('Status fetched');
  await expect(page.locator('.plan-results').first()).toContainText('Mock plan');
});

test('a real station keeps the plain fetched wording', async ({ page }) => {
  await page.route('**/api/plan', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const stop of body.plan.stops ?? []) {
      if (stop.station) stop.station.synthetic = false;
    }
    await route.fulfill({ response, json: body });
  });
  await planTrip(page);
  const meta = page.locator('.stop-card').first().locator('.meta.fetched');
  await expect(meta).toContainText('Status fetched');
  await expect(meta).not.toContainText('Sample status');
});
