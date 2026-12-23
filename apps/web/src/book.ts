/**
 * The trip book: a paper logbook that opens over the map with every fact of a
 * trip, one chapter after another. The tabs jump between chapters. Printing
 * uses the same pages, open or closed.
 */
import { formatDuration, formatInr } from './format.js';

export interface Chapter { key: string; tab: string; parts: HTMLElement[] }

export function buildBook(chapters: Chapter[]): HTMLElement {
  const book = document.createElement('section');
  book.className = 'book paper';
  book.setAttribute('aria-label', 'All the details');
  const head = document.createElement('div');
  head.className = 'book-tabs';
  const pages = document.createElement('div');
  pages.className = 'book-pages';
  pages.tabIndex = -1;
  const filled = chapters.filter((c) => c.parts.length > 0);
  for (const chapter of filled) {
    const page = document.createElement('div');
    page.className = 'book-page';
    page.dataset.page = chapter.key;
    page.append(...chapter.parts);
    pages.appendChild(page);
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'book-tab';
    tab.dataset.tab = chapter.key;
    tab.textContent = chapter.tab;
    tab.addEventListener('click', () => { pages.scrollTo({ top: page.offsetTop }); });
    head.appendChild(tab);
  }
  const mark = (): void => {
    const end = pages.scrollTop + pages.clientHeight >= pages.scrollHeight - 4;
    const all = Array.from(pages.children) as HTMLElement[];
    const now = end ? all[all.length - 1] : all.filter((p) => p.offsetTop <= pages.scrollTop + 60).pop() ?? all[0];
    head.querySelectorAll<HTMLElement>('.book-tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === now?.dataset.page));
  };
  pages.addEventListener('scroll', mark, { passive: true });
  head.querySelector('.book-tab')?.classList.add('on');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'x';
  close.textContent = 'x';
  close.setAttribute('aria-label', 'Close the details');
  close.addEventListener('click', () => { const results = book.parentElement; if (results) toggleBook(results, false); });
  book.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close.click();
  });
  book.append(head, close, pages);
  return book;
}

export function toggleBook(results: HTMLElement, open = !results.classList.contains('has-open-book')): void {
  results.classList.toggle('has-open-book', open);
  const button = results.querySelector<HTMLElement>('.open-book');
  button?.setAttribute('aria-expanded', String(open));
  if (open) results.querySelector<HTMLElement>('.book-pages')?.focus({ preventScroll: true });
  else if (results.contains(document.activeElement) || document.activeElement === document.body) button?.focus({ preventScroll: true });
}

/** Opens the book around something inside it, for example one stop. */
export function openBookAt(inside: HTMLElement): void {
  const results = inside.closest<HTMLElement>('.plan-results');
  if (results && !results.classList.contains('has-open-book')) toggleBook(results, true);
}

export interface TripTotals { totalMin: number | null; km: number | null; stops: number | null; cost: number | null; finalSoc: number | null }

/** The trip in one breath. Anything the plan does not know is said so. */
export function tripSentence(t: TripTotals): string {
  const far = t.km == null ? 'distance unknown' : `${Math.round(t.km).toLocaleString('en-IN')} km`;
  const charges = t.stops == null ? 'charging stops unknown' : t.stops === 0 ? 'no charging needed'
    : `${t.stops} charge${t.stops === 1 ? '' : 's'}, ${t.cost == null ? 'cost unknown' : `about ${formatInr(t.cost).replace('Rs. ', '₹')}`}`;
  const end = t.finalSoc == null ? 'charge on arrival unknown.' : `you roll in with ${Math.round(t.finalSoc)}%.`;
  return `<div class="trip-sum"><b>${formatDuration(t.totalMin)}</b><p>${far}, ${charges}. ${end}</p>
    <button type="button" class="open-book" aria-expanded="false">all the details</button></div>`;
}
