import { expect, test } from '@playwright/test';

for (const width of [390, 1280]) {
  test(`health, milestone and route suggestions stay quiet and usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/health', async route => {
      const response = await route.fetch();
      const health = await response.json();
      await route.fulfill({ json: { ...health, mock: false } });
    });
    await page.route('**/api/geocode?*', async route => {
      const name = new URL(route.request().url()).searchParams.get('q');
      const end = name === 'Jaipur';
      await route.fulfill({ json: { hits: [{ name, label: name, lat: end ? 26.91 : 28.61, lon: end ? 75.79 : 77.2 }] } });
    });
    await page.goto('/');
    // Live charger data carries no badge at all: the pill stays empty and
    // hidden, and the brand mark does not animate under reduced motion.
    const status = page.locator('#health-badge');
    await expect(status).toBeHidden();
    await expect(status).toHaveText('');
    await expect(page.locator('.planner-head .brand-mark')).toHaveCSS('animation-name', 'none');
    const from = page.getByRole('combobox', { name: 'From', exact: true });
    const to = page.getByRole('combobox', { name: 'To', exact: true });
    await expect(from).toBeVisible();
    await from.fill('Delhi');
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
    await expect(from).toHaveValue('Delhi');
    await to.fill('Jaipur');
    await expect(page.getByRole('option', { name: 'Jaipur', exact: true })).toBeVisible();
    await page.getByRole('option', { name: 'Jaipur', exact: true }).click();
    await expect(to).toHaveValue('Jaipur');
  });
}
