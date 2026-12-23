/**
 * The extra facts stay out of the way until asked for: the trip book, the rest
 * of a stop card, a saved row's actions and the ways to plan each open and
 * close by hand, with the keyboard as well as a tap.
 */
import { expect, test, type Page } from '@playwright/test';
import { emptyWorld } from './unfolded.js';

const saved = [{ id: 'a', name: 'Fixture trip', createdAt: '2026-01-03T00:00:00Z',
  origin: { label: 'Delhi', lat: 28.6, lon: 77.2 }, destination: { label: 'Jaipur', lat: 26.9, lon: 75.8 },
  routeDistanceKm: 280, geometry: [[28.6, 77.2], [26.9, 75.8]], vehicle: { label: 'Fixture EV' },
  totals: { totalTimeMin: 210, chargeTimeMin: 20, finalSocPct: 25 }, stations: [] }];

async function open(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.route(/^https?:\/\//, async (route) => {
    const { hostname } = new URL(route.request().url());
    if (hostname === 'localhost' || hostname === '127.0.0.1') await route.continue();
    else await route.abort();
  });
  await emptyWorld(page);
  await page.route('**/api/trips', (route) => route.fulfill({ json: { trips: saved } }));
  await page.goto('/');
}

async function plan(page: Page): Promise<void> {
  for (const [name, query] of [['From', 'Delhi'], ['To', 'Jaipur']] as const) {
    await page.getByRole('combobox', { name, exact: true }).fill(query);
    await page.locator('.suggestions:not(.hidden) .suggestion-item').first().click();
  }
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await expect(page.locator('.plan-results')).toBeVisible();
}

for (const width of [390, 1280]) {
  test(`the trip book opens, jumps between chapters and closes at ${width}px`, async ({ page }) => {
    await open(page, width);
    await plan(page);
    const book = page.locator('.book');
    const button = page.getByRole('button', { name: 'all the details', exact: true });
    await expect(book).toBeHidden();
    await expect(page.locator('.trip-sum')).toContainText('you roll in with');
    await button.click();
    await expect(book).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    for (const key of await book.locator('.book-tab').evaluateAll((tabs) => tabs.map((t) => (t as HTMLElement).dataset.tab!))) {
      await book.locator(`.book-tab[data-tab="${key}"]`).click();
      await expect(book.locator(`[data-page="${key}"]`)).toBeInViewport();
    }
    await page.keyboard.press('Escape');
    await expect(book).toBeHidden();
    await expect(button).toBeFocused();
    // Closed pages are out of the tab order.
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('.book'))).toBe(false);
    }
  });

  test(`a stop card shows the short version first at ${width}px`, async ({ page }) => {
    await open(page, width);
    await plan(page);
    await page.locator('.stop-marker').first().press('Enter');
    const sheet = page.locator('.stop-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.ss-more')).not.toHaveAttribute('open');
    await sheet.getByText('everything about this stop').click();
    await expect(sheet.getByRole('button', { name: /live/i }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  test(`saved trips fold their extra actions and filters at ${width}px`, async ({ page }) => {
    await open(page, width);
    await page.locator('#trips-button').click();
    const drawer = page.locator('#trips-drawer');
    await expect(drawer.locator('.trip-row')).toHaveCount(1);
    const remove = drawer.getByRole('button', { name: 'Delete', exact: true });
    await expect(remove).toBeHidden();
    await expect(drawer.locator('[data-trip-search]')).toBeHidden();
    await drawer.locator('.trip-more summary').click();
    await expect(remove).toBeVisible();
    await drawer.getByText('find, sort and compare').click();
    await expect(drawer.locator('[data-trip-search]')).toBeVisible();
  });
}

test('a classic drive fills both signs in one tap', async ({ page }) => {
  await open(page, 1280);
  await page.getByRole('combobox', { name: 'From', exact: true }).focus();
  await page.getByRole('button', { name: 'Chennai to Puducherry', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'From', exact: true })).toHaveValue('Chennai');
  await expect(page.getByRole('combobox', { name: 'To', exact: true })).toHaveValue('Puducherry');
});

test('typing chai pours some, then clears away', async ({ page }) => {
  await open(page, 1280);
  await page.keyboard.type('chai');
  await expect(page.locator('#toast-root')).toContainText('chai break!');
  await expect(page.locator('.chai-rain')).toHaveCount(1);
  await expect(page.locator('.chai-rain')).toHaveCount(0, { timeout: 25_000 });
});

for (const width of [390, 1280]) {
  test(`skip jumps the drive to its end at ${width}px`, async ({ page }) => {
    await open(page, width);
    await plan(page);
    const skip = page.getByRole('button', { name: 'Skip the animation', exact: true });
    await skip.click();
    await expect(page.locator('.drive-where')).toContainText('made it to');
    await expect(skip).toBeHidden();
    await expect(page.locator('.drive-play')).toHaveText('again');
    await expect(page.locator('.drive-play')).toBeFocused();
  });
}

test('the starting car plans with your own range, or without one', async ({ page }) => {
  await open(page, 1280);
  const bodies: Array<{ vehicle?: unknown }> = [];
  page.on('request', (request) => { if (request.url().endsWith('/api/plan')) bodies.push(request.postDataJSON() as { vehicle?: unknown }); });
  await page.getByRole('button', { name: 'set my real range', exact: true }).click();
  const range = page.getByLabel('Your real-world range with this car (km)');
  await expect(range).toBeFocused();
  await range.fill('420');
  await page.getByRole('button', { name: "that's my car", exact: true }).click();
  await expect(page.locator('.car-range')).toHaveText('real range 420 km');
  await plan(page);
  expect(bodies.at(-1)?.vehicle).toEqual({ realWorldRangeKm: 420 });

  await page.locator('[data-change]').click();
  await page.locator('.car-range').click();
  await range.fill('5');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await expect(page.locator('.error-box')).toContainText('20 to 1500 km');
  expect(bodies).toHaveLength(1);
  await page.locator('.car-range').click();
  await range.fill('');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Plan route', exact: true }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]?.vehicle).toBeUndefined();
});

test('the car moves on every screen refresh, not in slow steps', async ({ page }) => {
  await open(page, 1280);
  await plan(page);
  const share = await page.evaluate(() => new Promise<number>((done) => {
    const knob = document.querySelector('.drive-knob') as HTMLElement;
    let [frames, moves, was] = [0, 0, knob.style.left];
    const look = (): void => {
      frames += 1;
      if (knob.style.left !== was) { moves += 1; was = knob.style.left; }
      if (frames < 60) requestAnimationFrame(look); else done(moves / frames);
    };
    requestAnimationFrame(look);
  }));
  // Parked at a charger it stands still, so not every last frame has to move.
  expect(share).toBeGreaterThan(0.6);
});
