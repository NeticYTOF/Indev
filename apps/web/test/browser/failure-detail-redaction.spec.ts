import { expect, test } from '@playwright/test';

/**
 * A generic (non not_determined) planning failure must never echo the
 * server's raw string into the page: an upstream error can carry request
 * data or a credential. The fixed message stays; the secret must not
 * appear anywhere in the rendered DOM, collapsed or not.
 */
test('a generic failure never renders the server string', async ({ page }) => {
  const secret = 'SYNTHETIC-SECRET-12345';
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, mock: true, ai: false, chargersSeen: 0 } }));
  await page.route('**/api/plan', (route) => route.fulfill({
    status: 500,
    json: { error: `upstream exploded token=${secret}` },
  }));

  await page.goto('/');
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.locator('.planner-go').click();

  const box = page.locator('.error-box');
  await expect(box).toBeVisible();
  await expect(box.locator('.error-title')).toContainText('The planner could not finish this run');
  await expect(box).toContainText('Nothing was saved and no plan was made.');
  await expect(box.locator('details, .error-more, .error-raw')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(secret);
  await expect(page.locator('body')).not.toContainText('upstream exploded');
});
