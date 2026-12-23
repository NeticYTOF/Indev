/**
 * Small behaviours on top of the rendered page: dragging the battery, keyboard
 * shortcuts, and honest "something is happening" feedback. Nothing here changes
 * text, roles or results.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';

function deco(cls: string, html = ''): HTMLElement {
  const node = document.createElement('div');
  node.className = cls;
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = html;
  return node;
}

/** Tap or drag along the battery: drives the real stepper buttons. */
function batteryDrag(): void {
  const gauge = document.querySelector<HTMLElement>('.soc-gauge');
  const minus = document.querySelector<HTMLButtonElement>('.stepper-btn[data-step="-5"]');
  const plus = document.querySelector<HTMLButtonElement>('.stepper-btn[data-step="5"]');
  const value = document.querySelector<HTMLElement>('.stepper-value');
  const row = gauge?.closest<HTMLElement>('.soc-row');
  if (!gauge || !minus || !plus || !value || !row) return;
  gauge.classList.add('is-interactive');
  const current = (): number => parseInt(value.textContent ?? '', 10);
  const mirror = (): void => row.style.setProperty('--soc', String(current() / 100));
  new MutationObserver(mirror).observe(value, { childList: true, characterData: true, subtree: true });
  mirror();
  const setTo = (target: number): void => {
    for (let guard = 0; guard < 40; guard += 1) {
      const v = current();
      if (!Number.isFinite(v) || v === target) break;
      const btn = target > v ? plus : minus;
      if (btn.disabled) break;
      btn.click();
    }
  };
  const fromPointer = (x: number): number => {
    const r = gauge.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (x - r.left) / Math.max(1, r.width)));
    return Math.max(10, Math.min(100, Math.round((f * 100) / 5) * 5));
  };
  let dragging = false;
  gauge.addEventListener('pointerdown', (e) => {
    dragging = true;
    gauge.setPointerCapture?.(e.pointerId);
    gauge.classList.add('dragging');
    setTo(fromPointer(e.clientX));
  });
  gauge.addEventListener('pointermove', (e) => { if (dragging) setTo(fromPointer(e.clientX)); });
  const end = (): void => { dragging = false; gauge.classList.remove('dragging'); };
  gauge.addEventListener('pointerup', end);
  gauge.addEventListener('pointercancel', end);
}

/** `/` jumps to From, `?` shows the shortcut card. */
function shortcuts(): void {
  const card = deco('paper shortcut-card hidden', '<h2>shortcuts</h2><span><kbd>/</kbd>Search From</span><span><kbd>↑</kbd><kbd>↓</kbd>Move in suggestions</span><span><kbd>Enter</kbd>Pick or plan</span><span><kbd>Esc</kbd>Close</span><em>psst, try typing chai</em>');
  document.getElementById('app')?.appendChild(card);
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.matches('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') {
      const from = document.querySelector<HTMLInputElement>('.search-field[data-field="origin"] input');
      if (from && from.offsetParent !== null && getComputedStyle(from).visibility !== 'hidden') {
        e.preventDefault();
        from.focus();
        from.select();
      }
    } else if (e.key === '?') card.classList.toggle('hidden');
    else if (e.key === 'Escape') card.classList.add('hidden');
  });
  card.addEventListener('click', () => card.classList.add('hidden'));
}

/** A thin bar while a request to our own server is running. */
function activityBar(): void {
  const bar = deco('activity', '<i></i>');
  document.body.appendChild(bar);
  let open = 0;
  let timer = 0;
  const original = window.fetch;
  window.fetch = function watched(this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const promise = original.call(window, input, init);
    let ours = false;
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      ours = url.origin === location.origin && url.pathname.startsWith('/api/');
    } catch { /* not a URL we can read */ }
    if (ours) {
      open += 1;
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (open > 0) bar.classList.add('is-on'); }, 140);
      const done = (): void => {
        open -= 1;
        if (open > 0) return;
        clearTimeout(timer);
        timer = window.setTimeout(() => bar.classList.remove('is-on'), 260);
      };
      promise.then(done, done);
    }
    // The caller always gets the original promise.
    return promise;
  } as typeof window.fetch;
}

function connection(): void {
  const pill = deco('net-pill', 'You are offline. Waiting for a connection.');
  document.body.appendChild(pill);
  const sync = (): void => { pill.classList.toggle('is-on', !navigator.onLine); };
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
  sync();
}

/** Says so when the map is slow. Planning does not need it. */
function mapWait(map: MapLibreMap): void {
  if (map.loaded()) return;
  const note = deco('map-wait', 'The map is taking a while. Route planning still works.');
  document.getElementById('app')?.appendChild(note);
  const slow = window.setTimeout(() => note.classList.add('is-on'), 9000);
  map.once('load', () => {
    clearTimeout(slow);
    note.remove();
    document.documentElement.classList.add('map-ready');
  });
}

export function installInteractions(map: MapLibreMap): void {
  batteryDrag();
  shortcuts();
  activityBar();
  connection();
  mapWait(map);
}
