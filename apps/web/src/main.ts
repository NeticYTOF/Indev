/**
 * IndEV web app entry.
 */
import '@fontsource-variable/overpass';
// UI kit first: Basecoat (shadcn/ui components) under the app's own layout CSS.
import './ui/theme.css';
import './styles.css';

import './ai-settings.css';
import './stop-sheet.css';
import './ui/charge-chart.css';
// The Atlas shell is repainted by the roadbook layer: one cool ground,
// Overpass signage type, square controls and a single highway green.
import './ui/atlas.css';
import './ui/roadbook.css';
import '@fontsource-variable/archivo';
// The instrument layer: tokens, type, controls and states. Last word on the sheet.
import './ui/system.css';
import './ui/screens.css';
import { initMotion } from './ui/motion.js';
import { api, type HealthInfo } from './api.js';
import { createMap, setMapTheme } from './map.js';
import { renderPlanner } from './planner.js';
import { renderTripsDrawer, hideTripsDrawer } from './trips.js';
import { toast } from './toast.js';

const map = createMap(document.getElementById('map') as HTMLElement);

// --- Theme: paper by day, ink by night. The boot script in index.html has
// already restored the saved choice before first paint; this keeps the
// control, the document state and the browser chrome in agreement.
type ThemeMode = 'paper' | 'night';
const THEME_KEY = 'indev-theme';
const themeToggle = document.getElementById('theme-toggle') as HTMLButtonElement | null;
const themeLabel = themeToggle?.querySelector<HTMLElement>('.theme-label') ?? null;
const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
const themePalette: Record<ThemeMode, string> = { paper: '#eef1ec', night: '#101512' };
let themeMode: ThemeMode = document.documentElement.getAttribute('data-theme') === 'night' ? 'night' : 'paper';

function paintTheme(mode: ThemeMode, syncMap = false): void {
  themeMode = mode;
  document.documentElement.setAttribute('data-theme', mode);
  document.documentElement.classList.toggle('dark', mode === 'night');
  if (syncMap) setMapTheme(map, mode);
  if (themeMeta) themeMeta.setAttribute('content', themePalette[mode]);
  if (themeLabel) themeLabel.textContent = mode;
  if (themeToggle) {
    themeToggle.setAttribute('aria-label', 'Night theme');
    themeToggle.setAttribute('title', mode === 'night' ? 'Night theme' : 'Paper theme');
    themeToggle.setAttribute('aria-pressed', String(mode === 'night'));
  }
}
paintTheme(themeMode);
themeToggle?.addEventListener('click', () => {
  const next: ThemeMode = themeMode === 'night' ? 'paper' : 'night';
  // Suppress every transition for the swap frame so colors flip, not smear.
  document.documentElement.classList.add('theme-switching');
  paintTheme(next, true);
  void document.documentElement.offsetHeight;
  requestAnimationFrame(() => document.documentElement.classList.remove('theme-switching'));
  try { localStorage.setItem(THEME_KEY, next); } catch { /* storage can be unavailable */ }
});

// Mode badge (top cluster): the synthetic-data label is always visible in
// mock mode, over the map.
void (async () => {
  try {
    const health: HealthInfo = await api.health();
    const badge = document.getElementById('health-badge');
    if (badge) {
      badge.classList.remove('hidden');
      badge.classList.add(health.mock ? 'synthetic' : 'live');
      badge.innerHTML = health.mock
        ? '<span class="dot"></span> Synthetic data — mock mode'
        : '<span class="dot"></span> Live charger data';
    }
  } catch {
    toast('Server status unavailable — the health check failed.', 'warn');
  }
})();

const planner = document.getElementById('planner-panel') as HTMLElement;
const plannerController = renderPlanner(planner, map);

const mobileViewport = window.matchMedia('(max-width: 720px)');
const isMobile = (): boolean => mobileViewport.matches;

// mobile: the planner starts OPEN so the form is reachable first-paint;
// the FAB only appears once the sheet is dismissed. The FAB's expanded
// state is kept in sync so screen readers hear the sheet as open.
const sheetFab = document.getElementById('sheet-open') as HTMLButtonElement | null;
const setSheetOpen = (open: boolean): void => {
  planner.classList.toggle('open', open);
  sheetFab?.setAttribute('aria-expanded', String(open));
  if (open) {
    sheetFab?.classList.add('hidden');
  } else if (isMobile()) {
    sheetFab?.classList.remove('hidden');
  }
};
if (isMobile()) {
  planner.classList.add('open');
  sheetFab?.setAttribute('aria-expanded', 'true');
}

// CSS changes panel visibility at this breakpoint without a new page load.
// Preserve mobile open/closed state, but keep a visible entry when closed.
mobileViewport.addEventListener('change', () => {
  const visible = !isMobile() || planner.classList.contains('open');
  sheetFab?.classList.toggle('hidden', visible);
  sheetFab?.setAttribute('aria-expanded', String(visible));
});

sheetFab?.addEventListener('click', () => {
  setSheetOpen(true);
  // Move focus into the sheet so keyboard/AT users land inside it.
  const firstField = planner.querySelector<HTMLElement>('input, select, textarea');
  (firstField ?? planner).focus();
});

// Mobile sheet drag: pull the header down past 90px to dismiss (same target
// as the chevron button); smaller pulls snap back. Pointer-capture keeps the
// gesture single-pointer; the button itself never starts a drag.
const sheetHeader = planner.querySelector<HTMLElement>('.sheet-header');
let sheetDragStartY: number | null = null;
sheetHeader?.addEventListener('pointerdown', (e) => {
  if (!isMobile() || !planner.classList.contains('open')) return;
  if ((e.target as Element).closest('button')) return;
  sheetDragStartY = e.clientY;
  sheetHeader.setPointerCapture(e.pointerId);
});
sheetHeader?.addEventListener('pointermove', (e) => {
  if (sheetDragStartY == null) return;
  planner.style.setProperty('--drag-y', `${Math.max(0, e.clientY - sheetDragStartY)}px`);
});
const endSheetDrag = (e: PointerEvent): void => {
  if (sheetDragStartY == null) return;
  const dy = e.clientY - sheetDragStartY;
  sheetDragStartY = null;
  planner.style.removeProperty('--drag-y');
  if (dy > 90) planner.querySelector<HTMLButtonElement>('.sheet-dismiss')?.click();
};
sheetHeader?.addEventListener('pointerup', endSheetDrag);
sheetHeader?.addEventListener('pointercancel', endSheetDrag);

const drawer = document.getElementById('trips-drawer') as HTMLElement;
const tripsButton = document.getElementById('trips-button') as HTMLButtonElement;

// While the saved-trips drawer is open, the planner panel behind it is inert
// (removed from tab order + AT). Synced from the drawer's hidden class so
// every open/close path (button, compare launch, open trip, Escape) agrees.
const tripsDrawerEl = document.getElementById('trips-drawer');
if (tripsDrawerEl) {
  const syncPlannerInert = (): void => {
    planner.toggleAttribute('inert', !tripsDrawerEl.classList.contains('hidden'));
  };
  new MutationObserver(syncPlannerInert).observe(tripsDrawerEl, {
    attributes: true,
    attributeFilter: ['class'],
  });
  syncPlannerInert();
}
tripsButton.addEventListener('click', () => {
  if (drawer.classList.contains('hidden')) {
    renderTripsDrawer(drawer, map, plannerController.loadSavedRoute);
    drawer.classList.remove('hidden');
    tripsButton.setAttribute('aria-expanded', 'true');
    drawer.querySelector<HTMLElement>('[data-close]')?.focus({ preventScroll: true });
  } else {
    // Canonical close: restore focus if the click path lost it to the
    // hide (here focus is already on the owner button - harmless no-op).
    hideTripsDrawer(drawer);
  }
});

// Escape closes the drawer first; on mobile it can also dismiss the sheet,
// returning focus to the FAB that owns its expanded state.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!drawer.classList.contains('hidden')) {
    hideTripsDrawer(drawer);
    return;
  }
  if (isMobile() && planner.classList.contains('open')) {
    setSheetOpen(false);
    sheetFab?.focus();
  }
});

// Microinteractions: progressive enhancement, no framework.
initMotion();
