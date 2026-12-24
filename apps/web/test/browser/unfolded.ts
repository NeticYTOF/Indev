/**
 * The content specs check what a trip, a stop or a saved row says and does, not
 * how it is folded. This page opens every fold (trip book, "everything about
 * this stop", a saved row's "more", "find, sort and compare") as it appears.
 * folds.spec.ts covers opening and closing them by hand.
 */
import { expect, test as base, type Page } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      const seen = new WeakSet<Element>();
      const unfold = (): void => {
        document.querySelectorAll<HTMLDetailsElement>('details.trip-list-controls, details.trip-more, details.ss-more').forEach((fold) => {
          if (!seen.has(fold)) { seen.add(fold); fold.open = true; }
        });
        document.querySelectorAll('.plan-results > .book').forEach((book) => {
          if (!seen.has(book)) { seen.add(book); book.parentElement?.classList.add('has-open-book'); }
        });
      };
      new MutationObserver(unfold).observe(document, { childList: true, subtree: true });
    });
    await use(page);
  },
});

/** The map's one outside source, answered locally with an empty world. */
export async function emptyWorld(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/planet', (route) => route.fulfill({
    json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/none/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 },
  }));
}

/** Opens "more ways to plan": Thorough search. */
export const openExtras = (page: Page): Promise<void> => openPaper(page, '.extras-open');

/** Opens "plan with ai", the button by go!. */
export const openAi = (page: Page): Promise<void> => openPaper(page, '.ai-open');

async function openPaper(page: Page, opener: string): Promise<void> {
  const button = page.locator(opener);
  const change = page.locator('.plan-results [data-change]');
  if (await change.isVisible() && !(await button.isVisible())) await change.click();
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

export * from '@playwright/test';

/** Puts the trip book away, as on a phone before using what it covers. */
export async function closeBook(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Close the details', exact: true }).click();
  await expect(page.locator('.book')).toBeHidden();
}

/** Opens the saved trips; on a phone the open book has to be put away first. */
export async function openTrips(page: Page): Promise<void> {
  if (!(await page.locator('#trips-button').isVisible())) await closeBook(page);
  await page.locator('#trips-button').click();
}

/** With a trip on the road, "change it" brings the signs and go back. */
export async function changeTrip(page: Page): Promise<void> {
  await page.locator('[data-change]').click();
  await expect(page.locator('.planner-go')).toBeVisible();
}
