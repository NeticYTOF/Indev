/**
 * The map and the trip on it. The world itself is painted by pixel/world.ts;
 * this file owns the camera, the tappable stops and the names on the route.
 */
import * as maplibregl from 'maplibre-gl';
import { cumulativeKm, formatLegKm, pointAtDistance } from './leg-distance.js';
import { closeStopSheet } from './stop-sheet.js';
import { toast } from './toast.js';
import { Drive } from './drive.js';
import type { DriveProfile } from './drive-profile.js';
import { still } from './pixel/clock.js';
import { currentCar } from './pixel/roadside.js';
import { KEY_STYLE, S, startWorld, worldOf } from './pixel/world.js';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre builds its web worker from a URL derived from import.meta.url;
// bundlers can't follow that (dev serves it 504, build emits nothing -> 404
// and the map stays blank). Hand the library an explicit asset URL that
// Vite statically emits: `?url` copies the pre-bundled, self-contained
// worker file into the build and serves the exact file in dev.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// Must run before the first Map claims the worker pool.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

export interface MapStop {
  lat: number;
  lon: number;
  label: string;
  brand: string;
}

const PHONE = 760;
const phone = (): boolean => window.innerWidth <= PHONE;

/** All of India, whatever the shape of the window. */
function home(): { center: [number, number]; zoom: number } {
  const h = window.innerHeight - (phone() ? 460 : 330);
  return phone()
    ? { center: [79, 24.6], zoom: 3.5 }
    : { center: [81.5, 22.3], zoom: Math.max(3.6, Math.log2(h / (0.0816 * 512)) + 0.02) };
}

export function createMap(container: HTMLElement): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: KEY_STYLE,
    ...home(),
    minZoom: 3,
    maxZoom: 13,
    // One map pixel is three screen pixels; world.ts repaints every one.
    pixelRatio: 1 / S,
    canvasContextAttributes: { antialias: false, preserveDrawingBuffer: true },
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: { compact: true },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  startWorld(map);
  // Surface tile failures: the map still works, on plain grass.
  map.on('error', (e) => {
    const err = e as { error?: unknown; sourceId?: string };
    console.warn('[map]', JSON.stringify({ message: err.error instanceof Error ? err.error.message : String(err.error ?? 'unknown'), source: err.sourceId }));
  });
  // The credits start as the small (i) button; one tap opens them.
  map.once('load', () => {
    const credits = container.querySelector('.maplibregl-ctrl-attrib');
    credits?.classList.remove('maplibregl-compact-show');
    credits?.removeAttribute('open');
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  const locate = new maplibregl.GeolocateControl({ trackUserLocation: false, fitBoundsOptions: { maxZoom: 11 } });
  locate.on('error', (e) => toast((e as unknown as { code?: number }).code === 1
    ? 'Your browser is not sharing your location. Allow it for this site to use this button.'
    : 'Your device could not work out where it is.', 'warn', 6000));
  map.addControl(locate, 'bottom-right');
  return map;
}

export function showIndia(map: maplibregl.Map): void {
  map.easeTo({ ...home(), duration: still() ? 0 : 900 });
}

interface TripDraw {
  geometry: Array<[number, number]>; // [lon, lat]
  origin: { lat: number; lon: number; label: string };
  destination: { lat: number; lon: number; label: string };
  stops: MapStop[];
}

/** One drivable leg for the on-map distance pill (plan chainage, km). */
export interface MapLeg {
  km: number | null;
  startChainageKm: number | null;
  endChainageKm: number | null;
}

export interface DrawTripOptions {
  /** Makes stop markers buttons that open the stop's charger details. */
  onStopClick?: (index: number) => void;
  /** Leg distances shown as pills along the route. */
  legs?: readonly MapLeg[];
  /** Plan chainage total, used to place pills on the drawn geometry. */
  totalKm?: number | null;
  /** Planned battery along the route. Without it the car drives with no battery shown. */
  drive?: DriveProfile | null;
  /** The road length, for a trip with no battery profile. */
  km?: number | null;
  /** Catalogue id of the car, for its picture. */
  car?: string | null;
}

const legPills = new WeakMap<maplibregl.Map, { markers: maplibregl.Marker[]; onZoom: () => void }>();
const tripMarkers = new WeakMap<maplibregl.Map, maplibregl.Marker[]>();
const drawn = new WeakMap<maplibregl.Map, Array<[number, number]>>();
const drives = new WeakMap<maplibregl.Map, Drive>();

/** Draws a trip at once. The road, the car and the chargers need no tiles. */
export function drawTrip(map: maplibregl.Map, trip: TripDraw, options: DrawTripOptions = {}): void {
  clearTrip(map);
  drawn.set(map, trip.geometry);
  const markers: maplibregl.Marker[] = [];
  tripMarkers.set(map, markers);
  markers.push(makePin(map, trip.origin, 'A', 'origin'));
  trip.stops.forEach((s, i) => markers.push(makeStop(map, s, i + 1, options.onStopClick ? () => options.onStopClick?.(i) : undefined)));
  markers.push(makePin(map, trip.destination, 'B', 'destination'));
  if (options.legs && options.legs.length > 0) addLegPills(map, trip.geometry, options.legs, options.totalKm ?? null);
  const world = worldOf(map);
  if (world) {
    const drive = new Drive({
      world, trip, profile: options.drive ?? null, km: options.km ?? options.totalKm ?? null,
      car: options.car ?? currentCar(), onStop: options.onStopClick,
    });
    drives.set(map, drive);
    document.body.classList.add('on-trip');
  }
  fitRoute(map, trip.geometry);
}

/** Puts the drawn trip aside while its start is being changed. */
export function setTripAside(map: maplibregl.Map, aside: boolean): void {
  const drive = drives.get(map);
  if (!drive) return;
  if (aside) drive.suspend(); else drive.resume();
  document.body.classList.toggle('on-trip', !aside);
  for (const m of [...(tripMarkers.get(map) ?? []), ...(legPills.get(map)?.markers ?? [])]) m.getElement().hidden = aside;
  if (aside) showIndia(map); else reframeTrip(map);
}

/** Frames the drawn trip again. */
export function reframeTrip(map: maplibregl.Map): void {
  const line = drawn.get(map);
  if (line) fitRoute(map, line);
}

function fitRoute(map: maplibregl.Map, geometry: Array<[number, number]>): void {
  const bounds = geometry.reduce(
    (b, c) => b.extend(c),
    new maplibregl.LngLatBounds(geometry[0] as [number, number], geometry[0] as [number, number]),
  );
  const side = phone() ? 60 : Math.min(420, window.innerWidth * 0.26);
  // A short screen has a short map: fixed margins would leave the route no room.
  const tall = map.getContainer().clientHeight;
  map.fitBounds(bounds, {
    padding: { top: Math.min(130, tall * 0.46), bottom: Math.min(phone() ? 50 : 60, tall * 0.15), left: side, right: side },
    duration: still() ? 0 : 1200, maxZoom: 13,
  });
}

export function clearTrip(map: maplibregl.Map): void {
  // Details of a stop that is no longer drawn must never stay on screen.
  closeStopSheet({ restoreFocus: false });
  drives.get(map)?.destroy();
  drives.delete(map);
  drawn.delete(map);
  removeLegPills(map);
  tripMarkers.get(map)?.forEach((m) => m.remove());
  tripMarkers.delete(map);
  document.body?.classList.remove('on-trip');
}

function makePin(
  map: maplibregl.Map,
  at: { lat: number; lon: number; label: string },
  letter: 'A' | 'B',
  kind: 'origin' | 'destination',
): maplibregl.Marker {
  const el = document.createElement('div');
  el.className = `pin pin-${kind}`;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `${letter}: ${at.label}`);
  el.innerHTML = '<span class="pin-name"></span>';
  // Place names are outside text: set as text, never as markup.
  const name = el.querySelector?.('.pin-name');
  if (name) name.textContent = at.label.split(',')[0]?.trim() || letter;
  return new maplibregl.Marker({ element: el, anchor: 'top' }).setLngLat([at.lon, at.lat]).addTo(map);
}

export function makeStop(
  map: maplibregl.Map,
  stop: MapStop,
  number: number,
  onClick?: () => void,
): maplibregl.Marker {
  // exposed separately so saved-trip views can add interactive markers
  const el = document.createElement('div');
  el.className = 'stop-marker';
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `Charging stop ${number}: ${stop.label} (${stop.brand})`);
  el.innerHTML = `<span class="stop-marker-core"><span class="stop-num">${number}</span></span>`;
  el.dataset.stopIndex = String(number - 1);
  if (onClick) {
    // A real control: focusable, named for what it does, keyboard-operable.
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.classList.add('is-interactive');
    el.setAttribute('aria-label', `Charging stop ${number}: ${stop.label} (${stop.brand}) — show charger details`);
    el.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick(); }
    });
    el.style.cursor = 'pointer';
  }
  return new maplibregl.Marker({ element: el, anchor: 'bottom' })
    .setLngLat([stop.lon, stop.lat])
    .addTo(map);
}

/* ------------------------------------------------------------------ */
/* Stop focus + leg distance pills                                      */
/* ------------------------------------------------------------------ */

/** Highlight one stop marker (or none). */
export function setActiveStop(map: maplibregl.Map, index: number | null): void {
  for (const marker of tripMarkers.get(map) ?? []) {
    const el = marker.getElement();
    if (!el.classList.contains('stop-marker')) continue;
    const active = index != null && el.dataset.stopIndex === String(index);
    el.classList.toggle('is-active', active);
    if (el.getAttribute('role') === 'button') el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

/** Move the car to a stop and bring that stop into view, keeping the zoom. */
export function revealStop(map: maplibregl.Map, lngLat: [number, number], index?: number): void {
  if (index != null) drives.get(map)?.goToStop(index);
  try {
    map.easeTo({ center: lngLat, offset: phone() ? [0, 0] : [-160, 0], duration: still() ? 0 : 700 });
  } catch { /* map not ready: the sheet still opens */ }
}

function removeLegPills(map: maplibregl.Map): void {
  const pills = legPills.get(map);
  if (!pills) return;
  pills.markers.forEach((m) => m.remove());
  map.off('zoomend', pills.onZoom);
  map.off('moveend', pills.onZoom);
  legPills.delete(map);
}

function addLegPills(
  map: maplibregl.Map,
  geometry: Array<[number, number]>,
  legs: readonly MapLeg[],
  totalKm: number | null,
): void {
  removeLegPills(map);
  const cumulative = cumulativeKm(geometry);
  const markers: maplibregl.Marker[] = [];
  legs.forEach((leg) => {
    if (leg.km == null || leg.startChainageKm == null || leg.endChainageKm == null) return;
    const at = pointAtDistance(geometry, (leg.startChainageKm + leg.endChainageKm) / 2, totalKm, cumulative);
    if (!at) return;
    const el = document.createElement('div');
    el.className = 'leg-pill';
    el.setAttribute('aria-hidden', 'true');
    const dot = document.createElement('span');
    dot.className = 'leg-pill-dot';
    const km = document.createElement('span');
    km.className = 'leg-pill-km';
    km.textContent = formatLegKm(leg.km);
    el.append(dot, km);
    markers.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(at).addTo(map));
  });
  // Declutter: hide pills that would collide with a neighbour at this zoom.
  const anchors = (tripMarkers.get(map) ?? []).slice();
  const onZoom = (): void => {
    const shown: Array<{ x: number; y: number }> = [];
    // Chargers and landmarks stand up from their point.
    const discs = anchors.map((m) => {
      const at = map.project(m.getLngLat());
      return { x: at.x, y: at.y - 28 };
    });
    for (const marker of markers) {
      const p = map.project(marker.getLngLat());
      const crowded = map.getZoom() < 4.5 || shown.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 64)
        || discs.some((q) => Math.abs(q.x - p.x) < 50 && Math.abs(q.y - p.y) < 46);
      marker.getElement().classList.toggle('is-crowded', crowded);
      if (!crowded) shown.push({ x: p.x, y: p.y });
    }
  };
  map.on('zoomend', onZoom);
  map.on('moveend', onZoom);
  legPills.set(map, { markers, onZoom });
  onZoom();
}
