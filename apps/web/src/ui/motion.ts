/**
 * Motion layer: progressive enhancement over markup the app already renders.
 * Nothing here changes what a screen says, only how a change arrives.
 * Rules (docs/ui/DIRECTION.md section 6): transform and opacity only, one curve
 * family, four tempos, everything collapses under prefers-reduced-motion, and
 * nothing animates what a keyboard user repeats.
 */

const reduceMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Cells fill left to right when the charge level changes. */
function wireChargeGauge(root: ParentNode): void {
  const gauge = root.querySelector<HTMLElement>('.soc-gauge');
  if (!gauge || gauge.dataset.wired === 'true') return;
  gauge.dataset.wired = 'true';
  const cells = [...gauge.querySelectorAll<HTMLElement>('.soc-cell')];
  cells.forEach((cell, i) => cell.style.setProperty('--i', String(i)));
  let last = cells.filter((c) => c.classList.contains('on')).length;

  new MutationObserver(() => {
    const on = cells.filter((c) => c.classList.contains('on')).length;
    if (on === last) return;
    const growing = on > last;
    const edge = growing ? on - 1 : on;
    last = on;
    if (reduceMotion()) return;
    const cell = cells[edge];
    if (!cell) return;
    cell.classList.remove('cell-tick');
    void cell.offsetWidth;
    cell.classList.add('cell-tick');
  }).observe(gauge, { subtree: true, attributes: true, attributeFilter: ['class'] });
}

/** The two route tags travel to each other's place when the route is swapped. */
function wireSwap(root: ParentNode): void {
  const swap = root.querySelector<HTMLButtonElement>('.planner-swap');
  const plate = root.querySelector<HTMLElement>('.route-fields');
  if (!swap || !plate || swap.dataset.wired === 'true') return;
  swap.dataset.wired = 'true';

  swap.addEventListener('click', () => {
    if (reduceMotion()) return;
    const tags = [...plate.querySelectorAll<HTMLElement>('.search-icon')];
    if (tags.length !== 2) return;
    const boxes = tags.map((tag) => tag.getBoundingClientRect());
    tags.forEach((tag, i) => {
      const from = boxes[i];
      const to = boxes[i === 0 ? 1 : 0];
      if (!from.width || !to.width) return;
      const ghost = tag.cloneNode(true) as HTMLElement;
      ghost.classList.add('swap-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.cssText = `position:fixed;left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;margin:0;z-index:60;pointer-events:none`;
      document.body.append(ghost);
      const run = ghost.animate(
        [{ transform: 'translate(0,0)' }, { transform: `translate(${to.left - from.left}px,${to.top - from.top}px)` }],
        { duration: 240, easing: 'cubic-bezier(0.65,0,0.35,1)', fill: 'forwards' },
      );
      run.addEventListener('finish', () => ghost.remove());
    });
  });
}

/** One shared bar marks the suggestion the pointer is over. */
function wireSuggestionBar(list: HTMLElement): void {
  if (list.dataset.barWired === 'true') return;
  list.dataset.barWired = 'true';
  const bar = document.createElement('span');
  bar.className = 'sg-bar';
  bar.setAttribute('aria-hidden', 'true');
  list.append(bar);

  const move = (row: HTMLElement | null): void => {
    if (!row) {
      bar.style.opacity = '0';
      return;
    }
    const listBox = list.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    bar.style.opacity = '1';
    bar.style.height = `${rowBox.height}px`;
    bar.style.transform = `translateY(${rowBox.top - listBox.top + list.scrollTop}px)`;
  };

  list.addEventListener('pointerover', (event) => {
    const row = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="option"]');
    if (row && list.contains(row)) move(row);
  });
  list.addEventListener('pointerleave', () => move(null));
  list.addEventListener('keydown', () => move(null), true);
}

/** The trace draws from km 0, then the stops arrive in chainage order. */
function enterResults(scope: ParentNode): void {
  const results = scope.querySelector<HTMLElement>('.plan-results');
  if (!results || results.dataset.entered === 'true') return;
  results.dataset.entered = 'true';
  if (reduceMotion()) return;
  results.classList.add('is-entering');
  const plot = results.querySelector<HTMLElement>('.cc-plot');
  if (plot) {
    plot.classList.add('is-drawing');
    plot.addEventListener('animationend', () => plot.classList.remove('is-drawing'), { once: true });
  }
  window.setTimeout(() => results.classList.remove('is-entering'), 900);
}

/** A theme switch repaints; nothing animates its colours. */
function wireThemeGuard(): void {
  const toggle = document.getElementById('theme-toggle');
  if (!toggle || toggle.dataset.wired === 'true') return;
  toggle.dataset.wired = 'true';
  toggle.addEventListener('click', () => {
    const html = document.documentElement;
    html.classList.add('theme-switching');
    requestAnimationFrame(() => requestAnimationFrame(() => html.classList.remove('theme-switching')));
  });
}

export function initMotion(): void {
  const app = document.getElementById('app');
  if (!app) return;

  wireChargeGauge(app);
  wireSwap(app);
  wireThemeGuard();
  for (const list of app.querySelectorAll<HTMLElement>('.suggestions')) wireSuggestionBar(list);
  enterResults(app);

  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.suggestions')) wireSuggestionBar(node);
        if (node.matches('.plan-results') || node.querySelector('.plan-results')) enterResults(app);
        if (node.matches('.soc-gauge')) wireChargeGauge(app);
      }
    }
  }).observe(app, { childList: true, subtree: true });
}
