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
    const status = page.locator('#health-badge');
    await expect(status).toHaveText('Live charger data');
    expect(await status.locator('.dot').evaluate(dot => getComputedStyle(dot, '::after').content)).toBe('none');
    await expect(page.locator('.planner-head .brand-mark')).toHaveCSS('animation-name', 'none');
    const example = page.getByRole('button', { name: 'Search Delhi to Jaipur', exact: true });
    await expect(example).toHaveText('Delhi → Jaipur');
    if (width === 390) expect((await example.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await example.click();
    const from = page.getByRole('combobox', { name: 'From', exact: true });
    const to = page.getByRole('combobox', { name: 'To', exact: true });
    await expect(from).toHaveValue('Delhi');
    await expect(to).toHaveValue('');
    await page.getByRole('option', { name: 'Delhi', exact: true }).click();
    await expect(to).toHaveValue('Jaipur');
    await expect(page.getByRole('option', { name: 'Jaipur', exact: true })).toBeVisible();
  });
}
