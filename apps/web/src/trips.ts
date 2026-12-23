/**
 * Saved trips drawer: list, load (redraws route), delete.
 * Saved trips hold minimal station references; opening one draws the saved
 * geometry and lets each stop revalidate live via the station endpoint.
 */
import * as maplibregl from 'maplibre-gl';
import type { SavedTrip } from '@indeev/core';
import { api } from './api.js';
import { el, escapeHtml } from './planner.js';
import { clearTrip, drawTrip } from './map.js';
import { formatLegKm, tripLegs } from './leg-distance.js';
import { coverRoad } from './panels.js';
import { stopDetailsMapOptions, wireStopDetailButtons, type StopDetailsTrip } from './stop-details.js';
import {
  downloadJourneyBriefing,
  journeySourceFromSavedTrip,
  renderJourneyBriefingMarkup,
} from './journey-briefing.js';
import { buildBook, toggleBook, tripSentence } from './book.js';
import { driveProfile } from './drive-profile.js';
import { placeArt } from './pixel/art.js';
import { mountChargeChart, type ChargeChartSource } from './ui/charge-chart.js';
import { toast } from './toast.js';
import { buildReturnRouteDraft, buildSavedRouteDraft } from './saved-route.js';
import type { SavedRouteDraft } from './saved-route.js';
import { renderStationEvidencePanel, wireStationEvidence } from './station-evidence-panel.js';
import { safeStationId } from './station-evidence.js';
import { markTripDeleted } from './plan-panel.js';
import { storageWarningText, storageWarningElement } from './storage-warning.js';
import { formatDuration, placeLettering } from './format.js';
import { savedRouteGeometry } from './safe-url.js';
import { buildTripComparison } from './trip-compare.js';
import { clearTripComparisonView, renderTripComparisonWorkspace } from './trip-compare-view.js';
import {
  filterAndSortTrips,
  type TripListSort,
  type TripSourceFilter,
  type TripStatusFilter,
} from './trip-list.js';

/**
 * Hide the saved-trips drawer. Closing it leaves every in-drawer focus
 * target display:none - without an explicit move, keyboard focus silently
 * falls to <body> and the user restarts from the top of the tab order.
 * Focus is restored ONLY when the hide actually destroyed it (focus was
 * inside the drawer); an Escape pressed while typing in a planner field
 * must not yank focus from that field.
 */
export function hideTripsDrawer(drawer: HTMLElement): void {
  const focusInside = drawer.contains(document.activeElement);
  drawer.classList.add('hidden');
  coverRoad();
  document.getElementById('trips-button')?.setAttribute('aria-expanded', 'false');
  if (focusInside) {
    document.getElementById('trips-button')?.focus();
  }
}

type LoadSavedRoute = (draft: SavedRouteDraft) => boolean;

/**
 * In-memory drawer view state for the current page only. It is deliberately
 * never written to storage: route labels stay private to the open tab and a
 * page reload returns to the default view.
 */
const tripDrawerSession: {
  query: string;
  sort: TripListSort;
  source: TripSourceFilter;
  status: TripStatusFilter;
} = { query: '', sort: 'newest', source: 'all', status: 'all' };

interface DrawerSession {
  selectedIds: () => string[];
  refresh: (options?: { selectedIds?: string[]; focusKey?: string | null }) => void;
}
const drawerSessions = new WeakMap<HTMLElement, DrawerSession>();
const STABLE_FOCUS_SELECTORS = ['data-trip-search', 'data-trip-sort', 'data-trip-source', 'data-trip-status', 'data-trip-search-clear', 'data-trip-filters-clear', 'data-close', 'data-compare-selected'];
const activeStableFocus = (drawer: HTMLElement): string | null => {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && drawer.contains(active)
    ? STABLE_FOCUS_SELECTORS.find(selector => active.hasAttribute(selector)) : undefined;
  return key ? `[${key}]` : null;
};

function sourceFilterValue(value: string): TripSourceFilter {
  return value === 'live' || value === 'synthetic' || value === 'unknown' ? value : 'all';
}

function statusFilterValue(value: string): TripStatusFilter {
  return value === 'ok' || value === 'degraded' || value === 'unknown' ? value : 'all';
}

function safeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeText(value: unknown, fallback = 'Unknown'): string {
  return typeof value === 'string' && value.trim().length > 0 ? escapeHtml(value) : fallback;
}

function safeInteger(value: unknown): string {
  const number = safeNumber(value);
  return number != null && number >= 0 ? escapeHtml(String(Math.round(number))) : 'Unknown';
}

function safeSocText(value: unknown): string {
  const number = safeNumber(value);
  return number != null && number >= 0 && number <= 100
    ? escapeHtml(String(Math.round(number)))
    : 'Unknown';
}

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function coordinate(value: unknown): { lat: number; lon: number } | null {
  const point = record(value);
  const lat = point?.lat;
  const lon = point?.lon;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90 ||
      typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

interface SavedMapTrip {
  geometry: Array<[number, number]>; // [lon, lat]
  origin: { lat: number; lon: number; label: string };
  destination: { lat: number; lon: number; label: string };
  stops: Array<{ lat: number; lon: number; label: string; brand: string }>;
}

/**
 * Validate the WHOLE saved route before touching the map. An invalid vertex
 * rejects the drawing; the route is never filtered, stitched across gaps or
 * silently shortened. Callers show an explicit notice instead.
 */
function savedMapTrip(trip: unknown): SavedMapTrip | null {
  const raw = record(trip);
  if (!raw) return null;
  // SavedTrip.geometry is [lat, lon][]; the shared helper reverses the whole
  // validated tuple array to MapLibre order. No vertex pruning or repair.
  const geometry = savedRouteGeometry(raw.geometry);
  if (!geometry) return null;
  const origin = coordinate(raw.origin);
  const destination = coordinate(raw.destination);
  if (!origin || !destination) return null;
  // A missing list is not zero stops. The summary shows that the itinerary is
  // incomplete; the known route geometry itself is still drawn unchanged.
  const stations = Array.isArray(raw.stations) ? raw.stations : [];
  const stops: SavedMapTrip['stops'] = [];
  for (const station of stations) {
    const s = record(station);
    const point = coordinate(s);
    if (!s || !point) return null;
    stops.push({
      lat: point.lat, lon: point.lon,
      label: typeof s.name === 'string' && s.name.trim().length > 0 ? s.name : 'Unknown station',
      brand: 'other',
    });
  }
  return {
    geometry,
    origin: { ...origin, label: safeText(record(raw.origin)?.label, 'Origin') },
    destination: { ...destination, label: safeText(record(raw.destination)?.label, 'Destination') },
    stops,
  };
}

export function renderTripsDrawer(
  drawer: HTMLElement,
  map: maplibregl.Map,
  loadSavedRoute: LoadSavedRoute,
  options: { selectedIds?: string[]; focusKey?: string | null } = {},
): void {
  drawer.innerHTML = '';
  const focusAfterReplacement = document.activeElement;
  const selected = new Set<number>();
  let loadedTrips: SavedTrip[] = [];
  let searchQuery = tripDrawerSession.query;
  let sortOrder = tripDrawerSession.sort;
  let sourceFilter = tripDrawerSession.source;
  let statusFilter = tripDrawerSession.status;
  let loadState: 'loading' | 'ready' | 'unavailable' | 'error' = 'loading';
  let visibleIndices = new Set<number>();
  const session: DrawerSession = {
    selectedIds: () => [...selected]
      .map(index => loadedTrips[index]?.id)
      .filter((id): id is string => typeof id === 'string'),
    refresh: next => renderTripsDrawer(drawer, map, loadSavedRoute, next),
  };
  drawerSessions.set(drawer, session);
  const head = el(`
    <div class="drawer-head">
      <div>
        <h2 aria-label="Saved trips">my trips</h2>
        <p id="compare-selection-status" class="compare-selection-status" role="status" aria-live="polite">Select two trips to compare.</p>
      </div>
      <div class="drawer-head-actions">
        <button type="button" class="btn btn-ghost btn-compact" data-variant="outline" data-size="sm" data-compare-selected aria-describedby="compare-selection-status" disabled>Compare selected (0/2)</button>
        <button type="button" class="x" data-close aria-label="Close">x</button>
      </div>
    </div>
  `);
  drawer.appendChild(head);
  head.querySelector('[data-close]')?.addEventListener('click', () => {
    hideTripsDrawer(drawer);
  });

  const controls = el(`
    <details class="trip-list-controls"${tripDrawerSession.query || tripDrawerSession.sort !== 'newest' || tripDrawerSession.source !== 'all' || tripDrawerSession.status !== 'all' ? ' open' : ''}><summary>find, sort and compare</summary><div class="trip-controls-grid">
      <label class="trip-search-label" for="trip-search">Search saved trips</label>
      <input id="trip-search" class="input trip-search" type="search" autocomplete="off" placeholder="Name, origin or destination" data-trip-search disabled>
      <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-trip-search-clear disabled>Clear search</button>
      <label class="trip-sort-label" for="trip-sort">Sort</label>
      <select id="trip-sort" class="select trip-sort" data-trip-sort disabled>
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
        <option value="name">Name A–Z</option>
      </select>
      <label class="trip-sort-label" for="trip-source">Data</label>
      <select id="trip-source" class="select trip-sort" data-trip-source disabled>
        <option value="all">Any data</option>
        <option value="live">Live</option>
        <option value="synthetic">Mock</option>
        <option value="unknown">Unknown</option>
      </select>
      <label class="trip-sort-label" for="trip-status">Plan status</label>
      <select id="trip-status" class="select trip-sort" data-trip-status disabled>
        <option value="all">All statuses</option>
        <option value="ok">OK</option>
        <option value="degraded">Partial</option>
        <option value="unknown">Unknown</option>
      </select>
      <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-trip-filters-clear disabled>Clear all filters</button>
      </div>
      <p class="trip-list-result-count" data-trip-result-count role="status" aria-live="polite"></p>
    </details>
  `);
  drawer.appendChild(controls);
  const list = el('<div class="trip-list"></div>');
  drawer.appendChild(list);
  const hiddenNotice = el('<p class="hint hidden-selection-notice" role="status" aria-live="polite" hidden></p>');
  drawer.appendChild(hiddenNotice);
  const status = head.querySelector<HTMLButtonElement>('[data-compare-selected]');
  const selectionStatus = head.querySelector<HTMLElement>('#compare-selection-status');
  const searchInput = controls.querySelector<HTMLInputElement>('[data-trip-search]');
  const clearSearch = controls.querySelector<HTMLButtonElement>('[data-trip-search-clear]');
  const sortSelect = controls.querySelector<HTMLSelectElement>('[data-trip-sort]');
  const sourceSelect = controls.querySelector<HTMLSelectElement>('[data-trip-source]');
  const statusSelect = controls.querySelector<HTMLSelectElement>('[data-trip-status]');
  const clearFilters = controls.querySelector<HTMLButtonElement>('[data-trip-filters-clear]');
  const resultCount = controls.querySelector<HTMLElement>('[data-trip-result-count]');
  if (searchInput) searchInput.value = searchQuery;
  if (sortSelect) sortSelect.value = sortOrder;
  if (sourceSelect) sourceSelect.value = sourceFilter;
  if (statusSelect) statusSelect.value = statusFilter;

  const updateHiddenSelectionNotice = (): void => {
    const hidden = [...selected].filter((index) => !visibleIndices.has(index)).length;
    hiddenNotice.hidden = hidden === 0;
    if (hidden > 0) {
      hiddenNotice.textContent = `${hidden} selected trip${hidden === 1 ? '' : 's'} hidden by the current filters.`;
    }
  };

  const renderList = (): void => {
    if (loadState !== 'ready') return;
    list.innerHTML = '';
    const entries = filterAndSortTrips(loadedTrips, searchQuery, sortOrder, { source: sourceFilter, status: statusFilter });
    if (resultCount) resultCount.textContent = `Showing ${entries.length} of ${loadedTrips.length} saved trips.`;
    // With nothing saved, search, sort and filters describe work nobody can do.
    // Stay quiet, the same way the compare button does, and leave the empty
    // state to say what to do next.
    // Only a true first run hides them: with a query or filter still set the
    // reader is mid-task and needs the controls, and the field they are typing
    // in must keep focus.
    const untouched = searchQuery.length === 0 && sourceFilter === 'all' && statusFilter === 'all';
    controls.classList.toggle('hidden', loadedTrips.length === 0 && untouched);
    if (searchInput) searchInput.disabled = false;
    if (sortSelect) sortSelect.disabled = false;
    if (sourceSelect) sourceSelect.disabled = false;
    if (statusSelect) statusSelect.disabled = false;
    if (clearSearch) clearSearch.disabled = searchQuery.length === 0;
    if (clearFilters) clearFilters.disabled = searchQuery.length === 0 && sourceFilter === 'all' && statusFilter === 'all';
    if (entries.length === 0) {
      const filtered = searchQuery.trim().length > 0 || sourceFilter !== 'all' || statusFilter !== 'all';
      list.appendChild(el(filtered
        ? '<p class="hint">No saved trips match the current filters.</p>'
        : '<p class="hint">No saved trips yet. Plan a route, then save it.</p>'));
    } else {
      entries.forEach(({ trip, sourceIndex }) => {
        list.appendChild(renderTripRow(trip, sourceIndex, selected.has(sourceIndex), toggleSelection, map, drawer, loadSavedRoute));
      });
    }
    visibleIndices = new Set(entries.map(({ sourceIndex }) => sourceIndex));
    updateSelection();
  };

  const updateSelection = (announcement?: string): void => {
    updateHiddenSelectionNotice();
    const count = selected.size;
    // With nothing saved, "0 of 2 trips selected" and a disabled compare
    // button describe a comparison nobody can start. Stay quiet until there
    // is something to compare.
    const nothingSaved = loadedTrips.length === 0;
    if (status) {
      status.hidden = nothingSaved;
      status.textContent = `Compare selected (${count}/2)`;
      status.disabled = count !== 2;
    }
    if (selectionStatus) {
      selectionStatus.textContent = nothingSaved ? '' : (announcement ??
        (count === 2 ? 'Two trips selected. Compare them or remove one.'
          : count === 1 ? 'One selected - pick one more to compare.'
            : 'Select two trips to compare.'));
    }
    list.querySelectorAll<HTMLButtonElement>('[data-compare-toggle]').forEach((button) => {
      const index = Number(button.dataset.compareIndex);
      const active = selected.has(index);
      button.setAttribute('aria-pressed', String(active));
      button.textContent = active ? 'Remove from comparison' : 'Select to compare';
    });
  };

  searchInput?.addEventListener('input', () => {
    searchQuery = searchInput.value;
    tripDrawerSession.query = searchQuery;
    renderList();
  });
  clearSearch?.addEventListener('click', () => {
    if (!searchInput) return;
    searchInput.value = '';
    searchQuery = '';
    tripDrawerSession.query = '';
    renderList();
    searchInput.focus({ preventScroll: true });
  });
  sortSelect?.addEventListener('change', () => {
    const value = sortSelect.value;
    sortOrder = value === 'oldest' || value === 'name' ? value : 'newest';
    tripDrawerSession.sort = sortOrder;
    renderList();
  });
  sourceSelect?.addEventListener('change', () => {
    sourceFilter = sourceFilterValue(sourceSelect.value);
    tripDrawerSession.source = sourceFilter;
    renderList();
  });
  statusSelect?.addEventListener('change', () => {
    statusFilter = statusFilterValue(statusSelect.value);
    tripDrawerSession.status = statusFilter;
    renderList();
  });
  clearFilters?.addEventListener('click', () => {
    searchQuery = '';
    sourceFilter = 'all';
    statusFilter = 'all';
    tripDrawerSession.query = '';
    tripDrawerSession.source = 'all';
    tripDrawerSession.status = 'all';
    if (searchInput) searchInput.value = '';
    if (sourceSelect) sourceSelect.value = 'all';
    if (statusSelect) statusSelect.value = 'all';
    renderList();
    searchInput?.focus({ preventScroll: true });
  });

  const toggleSelection = (index: number): void => {
    if (selected.has(index)) {
      selected.delete(index);
      updateSelection();
      return;
    }
    if (selected.size >= 2) {
      updateSelection('Two trips already selected. Remove one before selecting another.');
      return;
    }
    selected.add(index);
    updateSelection();
  };

  status?.addEventListener('click', () => {
    if (selected.size !== 2) return;
    const slots = [...selected].sort((a, b) => a - b);
    const panel = document.getElementById('planner-panel') as HTMLElement;
    const returnToDrawer = (): void => {
      clearTripComparisonView();
      drawer.classList.remove('hidden');
      coverRoad();
      document.getElementById('trips-button')?.setAttribute('aria-expanded', 'true');
      const compare = head.querySelector<HTMLButtonElement>('[data-compare-selected]');
      const fallback = list.querySelector<HTMLButtonElement>('[data-compare-toggle]')
        ?? head.querySelector<HTMLButtonElement>('[data-close]');
      (compare && !compare.disabled ? compare : fallback)?.focus();
    };
    const drawComparison = (focusSwap = false): void => {
      const pair = slots.map((index) => loadedTrips[index] as SavedTrip);
      const comparison = buildTripComparison(pair);
      const root = renderTripComparisonWorkspace(panel, comparison, {
        onBack: returnToDrawer,
        onClear: () => {
          selected.clear();
          updateSelection('Comparison selection cleared.');
          returnToDrawer();
        },
        onSwap: () => {
          const first = slots[0] as number;
          slots[0] = slots[1] as number;
          slots[1] = first;
          drawComparison(true);
        },
        onRemove: (slot) => {
          selected.delete(slots[slot === 'A' ? 0 : 1] as number);
          updateSelection(`Removed route ${slot} from the comparison.`);
          returnToDrawer();
        },
        onOpen: (slot) => {
          clearTripComparisonView();
          openSavedTrip(pair[slot === 'A' ? 0 : 1] as SavedTrip, map, loadSavedRoute);
        },
        onEdit: (slot) => {
          clearTripComparisonView();
          if (loadSavedRoute(buildSavedRouteDraft(pair[slot === 'A' ? 0 : 1] as SavedTrip))) {
            hideTripsDrawer(drawer);
            toast('Saved route loaded for review — plan manually when ready.');
          }
        },
      });
      if (focusSwap) root.querySelector<HTMLElement>('[data-compare-swap]')?.focus();
      else root.focus();
    };
    drawer.classList.add('hidden');
    coverRoad();
    document.getElementById('trips-button')?.setAttribute('aria-expanded', 'false');
    clearTrip(map);
    drawComparison();
  });

  const load = async (): Promise<void> => {
    list.innerHTML = '<p class="hint">Loading…</p>';
    try {
      const { trips } = await api.trips();
      if (!head.isConnected || drawerSessions.get(drawer) !== session) return;
      list.innerHTML = '';
      const tripsKnown = Array.isArray(trips);
      loadedTrips = tripsKnown ? trips : [];
      selected.clear();
      for (const id of options.selectedIds ?? []) {
        const index = loadedTrips.findIndex(trip => trip?.id === id);
        if (index >= 0 && selected.size < 2) selected.add(index);
      }
      if (!tripsKnown) {
        loadState = 'unavailable';
        if (searchInput) searchInput.disabled = true;
        if (sortSelect) sortSelect.disabled = true;
        if (sourceSelect) sourceSelect.disabled = true;
        if (statusSelect) statusSelect.disabled = true;
        if (clearFilters) clearFilters.disabled = true;
        if (resultCount) resultCount.textContent = 'Saved trip list is unavailable.';
        list.appendChild(el('<p class="hint">Saved trip list is unavailable.</p>'));
        updateSelection();
        return;
      }
      loadState = 'ready';
      renderList();
      if (options.focusKey && head.isConnected && drawerSessions.get(drawer) === session &&
          !drawer.classList.contains('hidden') && document.activeElement === focusAfterReplacement) {
        drawer.querySelector<HTMLElement>(options.focusKey)?.focus({ preventScroll: true });
      }
    } catch {
      loadState = 'error';
      if (searchInput) searchInput.disabled = true;
      if (sortSelect) sortSelect.disabled = true;
      if (sourceSelect) sourceSelect.disabled = true;
      if (statusSelect) statusSelect.disabled = true;
      if (clearFilters) clearFilters.disabled = true;
      list.innerHTML = '';
      if (resultCount) resultCount.textContent = 'Saved trips could not be loaded.';
      // The server's message can carry request data or a credential, so the
      // drawer says what happened and what to do, never what the server said.
      list.appendChild(el('<p class="hint">Could not load trips. Close this panel and open it again to retry.</p>'));
    }
  };
  void load();
}

function renderTripRow(
  trip: SavedTrip,
  index: number,
  selected: boolean,
  onCompareToggle: (index: number) => void,
  map: maplibregl.Map,
  drawer: HTMLElement,
  loadSavedRoute: LoadSavedRoute,
): HTMLElement {
  const raw = record(trip) ?? {};
  const stationsKnown = Array.isArray(raw.stations);
  const stations = stationsKnown ? raw.stations as unknown[] : [];
  const countText = stationsKnown ? String(stations.length) : 'Unknown';
  const countLabel = stationsKnown ? `stop${stations.length === 1 ? '' : 's'}` : 'stops';
  const totals = record(raw.totals) ?? {} as SavedTrip['totals'];
  const row = el(`
    <div class="trip-row">
      <button type="button" class="trip-main" data-open aria-label="Open">
        <span class="trip-name">${safeText(raw.name)}</span>
        <span class="trip-sub">
          ${safeText(record(raw.origin)?.label)} → ${safeText(record(raw.destination)?.label)}
          · ${safeInteger(raw.routeDistanceKm)} km
          · ${escapeHtml(countText)} ${escapeHtml(countLabel)}
          · ${escapeHtml(formatDuration(safeNumber(totals.totalTimeMin)))}
          ${raw.source === 'synthetic' ? '· <span class="synthetic-note">mock</span>' : raw.source !== 'live' ? '· <span class="unknown-note">source unknown</span>' : ''}
          ${raw.status === 'degraded' ? '· <span class="degraded-note">partial coverage</span>' : raw.status !== 'ok' ? '· <span class="unknown-note">status unknown</span>' : ''}
        </span>
      </button>
      <details class="trip-more"><summary aria-label="More for this trip">more</summary><div class="trip-actions">
        <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-compare-toggle data-compare-index="${index}" aria-pressed="${selected}">${selected ? 'Remove from comparison' : 'Select to compare'}</button>
        <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-return title="Load swapped endpoints as a new return-direction plan">Return trip</button>
        <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-edit>Edit route</button>
        <button type="button" class="btn btn-compact btn-danger-ghost" data-variant="destructive" data-size="sm" data-delete>Delete</button>
      </div></details>
    </div>
  `);
  // The landmark of each end, like on the map.
  const picture = (place: unknown): HTMLCanvasElement | null => {
    const at = coordinate(place);
    if (!at) return null;
    const label = record(place)?.label;
    const art = placeArt({ ...at, label: typeof label === 'string' ? label : '' });
    const canvas = document.createElement('canvas');
    canvas.width = art.width;
    canvas.height = art.height;
    canvas.getContext('2d')?.drawImage(art.canvas(), 0, 0);
    return canvas;
  };
  const main = row.querySelector('.trip-main') as HTMLElement;
  const [from, to] = [picture(raw.origin), picture(raw.destination)];
  if (from) main.prepend(from);
  if (to) main.append(to);

  row.querySelector('[data-compare-toggle]')?.addEventListener('click', () => onCompareToggle(index));

  row.querySelector('[data-open]')?.addEventListener('click', () => {
    clearTripComparisonView();
    drawer.classList.add('hidden'); // hide directly: focus lands on the
    coverRoad();
    document.getElementById('trips-button')?.setAttribute('aria-expanded', 'false');
    // trip summary below, not on the drawer's owner control
    openSavedTrip(trip, map, loadSavedRoute);
  });

  row.querySelector('[data-return]')?.addEventListener('click', () => {
    clearTripComparisonView();
    // Only the swapped endpoints and known vehicle facts enter the composer.
    // No reverse geometry, stops, totals, saved results or network call.
    if (!loadSavedRoute(buildReturnRouteDraft(trip))) return;
    hideTripsDrawer(drawer);
    toast('New return-direction plan loaded — review, then plan manually.');
  });

  row.querySelector('[data-edit]')?.addEventListener('click', () => {
    clearTripComparisonView();
    // Only copy into the composer. No plan, geocode, station or AI request
    // starts here, and the saved trip itself is never modified.
    if (!loadSavedRoute(buildSavedRouteDraft(trip))) return;
    hideTripsDrawer(drawer);
    toast('Saved route loaded for review — plan manually when ready.');
  });

  row.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const btn = row.querySelector<HTMLButtonElement>('[data-delete]');
    // Single-flight: a second click during the flight would fire a
    // duplicate DELETE (the 404 it gets would toast a false 'Could not
    // delete' right after the first one succeeded).
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await api.deleteTrip(trip.id);
      const body: unknown = await res.json().catch(() => null);
      const warning = storageWarningText(body);
      if (res.ok) {
        const session = drawerSessions.get(drawer);
        const selectedIds = (session?.selectedIds() ?? []).filter(id => id !== trip.id);
        const focusKey = activeStableFocus(drawer);
        if (!focusKey && (document.activeElement === document.body || drawer.contains(document.activeElement))) {
          document.getElementById('trips-button')?.focus();
        }
        if (session) session.refresh({ selectedIds, focusKey }); else renderTripsDrawer(drawer, map, loadSavedRoute);
        markTripDeleted(trip.id);
        if (warning) drawer.querySelector('.drawer-head')?.after(storageWarningElement(`Trip deleted. ${warning}`));
        toast(warning ? `Trip deleted. ${warning}` : 'Trip deleted.', warning ? 'warn' : 'info', warning ? 12_000 : 4_200);
      } else {
        if (warning) drawer.querySelector('.drawer-head')?.after(storageWarningElement(warning));
        btn.disabled = false;
        if (document.activeElement === document.body) btn.focus();
        toast('Could not delete the trip.', 'bad');
      }
    } catch {
      btn.disabled = false;
      if (document.activeElement === document.body) btn.focus();
      toast('Could not delete the trip.', 'bad');
    }
  });

  return row;
}

/** The saved facts in the plan's own shape, for the drive and the chart. */
function savedAsPlan(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...raw,
    stops: Array.isArray(raw.stations) ? raw.stations.map((s) => ({ ...(record(s) ?? {}), station: { name: record(s)?.name } })) : null,
  };
}

/** Draw a saved trip on the map (refs only) and show a ref-based summary. */
function openSavedTrip(
  trip: SavedTrip,
  map: maplibregl.Map,
  loadSavedRoute: LoadSavedRoute,
): void {
  const mapTrip = savedMapTrip(trip);
  const savedRaw = record(trip) ?? {};
  const detailsTrip: StopDetailsTrip | null = Array.isArray(savedRaw.stations) ? {
    source: 'saved',
    stops: savedRaw.stations as unknown[],
    originLabel: record(savedRaw.origin)?.label,
    destinationLabel: record(savedRaw.destination)?.label,
    totalDistanceKm: record(savedRaw.totals)?.distanceKm,
    cards: () => document.querySelector('.saved-stops'),
    cardSelector: '.saved-stop',
  } : null;
  if (mapTrip) {
    drawTrip(map, mapTrip, {
      ...(detailsTrip ? stopDetailsMapOptions(map, detailsTrip) : {}),
      drive: driveProfile(savedAsPlan(savedRaw)),
      km: safeNumber(savedRaw.routeDistanceKm),
      car: typeof record(savedRaw.vehicle)?.catalogId === 'string' ? record(savedRaw.vehicle)?.catalogId as string : 'custom',
    });
  } else if (map && typeof (map as unknown as Record<string, unknown>).getSource === 'function') {
    // Never leave an earlier live plan drawn under a saved-trip summary, and
    // never draw a filtered or reconstructed version of this saved route.
    clearTrip(map);
  }
  const panel = document.getElementById('planner-panel') as HTMLElement;
  renderSavedSummary(panel, trip, loadSavedRoute, mapTrip == null, detailsTrip ? { map, trip: detailsTrip } : null);
  panel.classList.remove('is-editing');
  // The button that opened this trip vanished with the drawer - land
  // focus on the attention target (the freshly rendered summary) instead
  // of letting it fall to <body>. After the sheet opens, so the target is
  // visible (hidden elements are not focusable).
  panel.querySelector<HTMLElement>('.plan-results')?.focus();
  toast('Saved trip loaded — station cards fetch current details on request.');
}

function renderSavedSummary(
  panel: HTMLElement,
  trip: SavedTrip,
  loadSavedRoute: LoadSavedRoute,
  mapOmitted: boolean,
  details: { map: maplibregl.Map; trip: StopDetailsTrip } | null = null,
): void {
  let results = panel.querySelector<HTMLElement>('.plan-results');
  if (!results) {
    results = el('<section class="plan-results" aria-label="Saved trip"></section>') as HTMLElement;
    panel.appendChild(results);
  }
  // The section may be REUSED from a live plan (no tabindex there): make
  // it programmatically focusable so openSavedTrip can land focus on it.
  results.setAttribute('tabindex', '-1');
  const raw = record(trip) ?? {};
  const savedLegs = tripLegs({
    originLabel: record(raw.origin)?.label, destinationLabel: record(raw.destination)?.label,
    stops: Array.isArray(raw.stations) ? raw.stations as unknown[] : [],
    totalDistanceKm: record(raw.totals)?.distanceKm,
  });
  const stationsKnown = Array.isArray(raw.stations);
  const stations = stationsKnown ? raw.stations as unknown[] : [];
  const countText = stationsKnown ? String(stations.length) : 'Unknown';
  const countLabel = stationsKnown ? `stop${stations.length === 1 ? '' : 's'}` : 'stops';
  const totals = record(raw.totals) ?? {} as SavedTrip['totals'];
  const vehicle = record(raw.vehicle) ?? {} as SavedTrip['vehicle'];
  const origin = record(raw.origin) ?? {};
  const destination = record(raw.destination) ?? {};
  const createdAt = typeof raw.createdAt === 'string' && Number.isFinite(Date.parse(raw.createdAt))
    ? escapeHtml(new Date(raw.createdAt).toLocaleString('en-IN'))
    : 'Unknown';
  const page = document.createElement('div');
  page.innerHTML = `
    <div class="banners">
      ${raw.source === 'synthetic' ? '<div class="banner banner-synthetic">Mock plan — not live charger data.</div>' : ''}
      ${raw.status === 'degraded' ? '<div class="banner banner-warn">This plan was saved with partial charger coverage.</div>' : ''}
      ${mapOmitted ? '<div class="banner banner-warn">Saved route geometry or stop coordinates were invalid or unavailable; no map route was drawn. The saved trip was not changed.</div>' : ''}
      ${stationsKnown ? '' : '<div class="banner banner-warn">Stored stop list is Unknown — this saved trip\'s itinerary is incomplete.</div>'}
    </div>
    <div class="plan-head">
      <div class="plan-route">
        <span class="origin">${safeText(origin.label)}</span>
        <span class="arrow">→</span>
        <span class="destination">${placeLettering(safeText(destination.label))}</span>
      </div>
      <div class="plan-vehicle">
        ${safeText(vehicle.label)} · your real-world range ${safeNumber(vehicle.realWorldRangeKm) != null ? `${safeInteger(vehicle.realWorldRangeKm)} km` : 'Unknown'} · ${safeNumber(vehicle.claimedRangeKm) != null ? `${safeInteger(vehicle.claimedRangeKm)} km claimed` : 'claim Unknown'}
        ${typeof vehicle.realWorldRangeKm !== 'number' && vehicle.realWorldRangeKm != null ? `<span class="legacy-fact"> · legacy stored real-world text: ${safeText(String(vehicle.realWorldRangeKm))} (not a usable range)</span>` : ''}
        ${typeof vehicle.claimedRangeKm !== 'number' && vehicle.claimedRangeKm != null ? `<span class="legacy-fact"> · legacy stored claim text: ${safeText(String(vehicle.claimedRangeKm))} (not a usable claim)</span>` : ''}
      </div>
    </div>
    <div class="trip-strip">
      <div class="strip-cell"><span class="strip-num">${escapeHtml(formatDuration(safeNumber(totals.totalTimeMin)))}</span><span class="strip-label">Total time</span></div>
      <div class="strip-cell"><span class="strip-num">${safeInteger(raw.routeDistanceKm)}<span class="unit">km</span></span><span class="strip-label">Distance</span></div>
      <div class="strip-cell"><span class="strip-num">${escapeHtml(countText)}</span><span class="strip-label">${escapeHtml(countLabel)}</span></div>
      <div class="strip-cell"><span class="strip-num">${safeNumber(totals.estPriceInr) != null ? escapeHtml(`Rs. ${Math.round(safeNumber(totals.estPriceInr) as number).toLocaleString('en-IN')}`) : '—'}</span><span class="strip-label">Est. cost</span></div>
      <div class="strip-cell accent"><span class="strip-num">${safeSocText(totals.finalSocPct)}<span class="unit">%</span></span><span class="strip-label">Arrival charge</span></div>
      <div class="strip-cell"><span class="strip-num">${escapeHtml(formatDuration(safeNumber(totals.chargeTimeMin)))}</span><span class="strip-label">Charging time</span></div>
    </div>
    <div class="trip-buttons">
      <button type="button" class="b" data-return-saved aria-label="Plan return trip">and back</button>
      <button type="button" class="b" data-edit-saved aria-label="Edit route">change it</button>
    </div>
    <div class="plan-actions saved-briefing-actions">
      <button type="button" class="btn btn-ghost" data-variant="outline" data-itinerary-export>Journey itinerary (HTML)</button>
      <button type="button" class="btn btn-ghost" data-variant="outline" data-print>Print itinerary</button>
    </div>
    <div class="banner banner-soft saved-when">
      Saved on ${createdAt}. Charger status is never stored — station cards below fetch current
      details on request (mock data is labelled as such).
    </div>
    <div class="stops saved-stops">
      ${stations
        .map((station, i) => {
          const s = record(station) ?? {};
          const stationId = safeStationId(s.stationId);
          const legIn = savedLegs[i];
          const legNext = savedLegs[i + 1];
          return `
        <article class="stop-card timeline saved-stop" data-station-id="${stationId != null ? escapeHtml(String(stationId)) : 'Unknown'}">
          <div class="stop-rail" aria-hidden="true">
            <span class="stop-node">${i + 1}</span>
            <span class="node-line"></span>
          </div>
          <div class="stop-main">
            <div class="stop-head">
              <div class="stop-title"><span class="stop-name">${safeText(s.name, 'Unknown station')}</span></div>
              <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-revalidate${stationId == null ? ' disabled aria-label="Fetch unavailable — station id Unknown"' : ''}>Fetch current details</button>
            </div>
            <div class="stop-leg" data-stop-leg>${legIn?.km != null ? `${escapeHtml(formatLegKm(legIn.km))} from ${safeText(legIn.fromLabel)}` : 'Distance from previous stop Unknown'}</div>
            <button type="button" class="btn btn-compact saved-stop-details" data-variant="secondary" data-size="sm" data-saved-stop-details>Charger details</button>
            <div class="stop-body">
              ${renderStationEvidencePanel({
                savedStation: s,
                plannedFacts: {
                  tariffPerKwh: s.pricePerKwh as number | null,
                  chargeKwh: s.chargeKwh as number | null,
                  chargeTimeMin: s.chargeTimeMin as number | null,
                  arriveSocPct: s.arriveSocPct as number | null,
                  leaveSocPct: s.leaveSocPct as number | null,
                },
              })}
            </div>
          </div>
        </article>${legNext ? `
        <div class="leg-connector${i === stations.length - 1 ? ' is-final' : ''}" data-leg-to="${legNext.toIndex}">
          <span class="leg-connector-line" aria-hidden="true"></span>
          <span class="leg-connector-text">${i === stations.length - 1 ? 'Final leg · ' : ''}<strong>${escapeHtml(legNext.km == null ? 'Distance Unknown' : formatLegKm(legNext.km))}</strong> to ${safeText(legNext.toLabel)}</span>
        </div>` : ''}`;
        })
        .join('')}
    </div>
  `;
  const part = (selector: string): HTMLElement[] => {
    const node = page.querySelector<HTMLElement>(selector);
    return node ? [node] : [];
  };
  const source = journeySourceFromSavedTrip(trip);
  const chart = document.createElement('section');
  chart.setAttribute('aria-label', 'Battery along the route');
  const charted = mountChargeChart(chart, savedAsPlan(raw) as ChargeChartSource);
  const sum = el(tripSentence({
    totalMin: safeNumber(totals.totalTimeMin), km: safeNumber(raw.routeDistanceKm), stops: stationsKnown ? stations.length : null,
    cost: safeNumber(totals.estPriceInr), finalSoc: safeNumber(totals.finalSocPct),
  }));
  results.classList.remove('has-open-book');
  results.replaceChildren(...part('.banners'), sum, ...part('.trip-buttons'), buildBook([
    { key: 'trip', tab: 'the trip', parts: [...part('.plan-head'), ...part('.trip-strip'), ...part('.saved-when')] },
    { key: 'stops', tab: 'stops', parts: part('.saved-stops') },
    { key: 'battery', tab: 'battery', parts: charted ? [chart] : [] },
    { key: 'table', tab: 'timetable', parts: [el(renderJourneyBriefingMarkup(source))] },
    { key: 'take', tab: 'take it with you', parts: part('.plan-actions') },
  ]));
  sum.querySelector('.open-book')?.addEventListener('click', () => toggleBook(results as HTMLElement));
  if (details) wireStopDetailButtons(details.map, details.trip, '.saved-stop [data-saved-stop-details]');

  results.querySelector('[data-return-saved]')?.addEventListener('click', () => {
    if (loadSavedRoute(buildReturnRouteDraft(trip))) {
      toast('New return-direction plan loaded — review, then plan manually.');
    }
  });

  results.querySelector('[data-edit-saved]')?.addEventListener('click', () => {
    // The summary is replaced by the composer draft; storage is untouched.
    loadSavedRoute(buildSavedRouteDraft(trip));
  });

  results.querySelector('[data-itinerary-export]')?.addEventListener('click', () => {
    try {
      downloadJourneyBriefing(source);
      toast('Journey itinerary downloaded.');
    } catch {
      toast('Itinerary export failed.', 'bad');
    }
  });
  results.querySelector('[data-print]')?.addEventListener('click', () => {
    try {
      window.print();
    } catch {
      toast('Print is unavailable in this browser.', 'bad');
    }
  });

  results.querySelectorAll<HTMLElement>('.saved-stop').forEach((card, index) => {
    const stationId = safeStationId(record(stations[index])?.stationId);
    if (card && stationId != null) wireStationEvidence(card, {
      buttonSelector: '[data-revalidate]',
      stationId,
    });
  });
}
