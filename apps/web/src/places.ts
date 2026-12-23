/**
 * Places on the map. The big cities have landmarks; every other town gets its
 * real name from the map as you zoom in; and any spot at all can be tapped to
 * drop a pin. All of it fills the same two signs as the search does.
 *
 * Pointer shortcuts only, so they stay out of the tab order and the
 * accessibility tree: the search boxes do the same job there.
 */
import * as maplibregl from 'maplibre-gl';
import type { PlannerController } from './planner.js';
import { CITIES, DOT, LAND, TOWN, placeArt, type Sprite } from './pixel/art.js';
import { S, worldOf, type Spot } from './pixel/world.js';

interface Place { label: string; lat: number; lon: number }
interface Shown extends Place { art: Sprite | null; rank: number }

/** Roughly India, so names across the border do not crowd the map. */
const INDIA: Array<[number, number]> = [[68, 24], [69, 22], [72, 7], [80.5, 6.5], [80.4, 13.5], [82.5, 15.5], [87.5, 20.8], [88.9, 21.6], [88.8, 24.2], [88, 24.7], [88.2, 26.2], [89.8, 25.9], [89.9, 25.2], [92.3, 25], [91.3, 23.9], [92.2, 22.9], [92.6, 21.9], [94.5, 24], [97.4, 27.6], [96, 29.4], [92, 27.7], [88.8, 28], [88.1, 27.6], [88.1, 26.5], [84, 27.4], [80.1, 28.8], [81, 30.2], [78.8, 32.5], [79.3, 35], [74, 36.9], [73.8, 33], [74.7, 31.4], [73.5, 29.8], [70.5, 28], [70.1, 25.7]];
function inIndia(lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = INDIA.length - 1; i < INDIA.length; j = i, i += 1) {
    const [a, b] = [INDIA[i] as [number, number], INDIA[j] as [number, number]];
    if ((a[1] > lat) !== (b[1] > lat) && lon < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

const short = (label: string): string => label.split(',')[0]?.trim() || label;
const same = (a: Place, b: Place): boolean => Math.abs(a.lat - b.lat) < 0.12 && Math.abs(a.lon - b.lon) < 0.12;

export function installPlaces(map: maplibregl.Map, planner: PlannerController): void {
  const world = worldOf(map);
  if (!world) return;
  const layer = document.createElement('div');
  layer.className = 'towns';
  layer.setAttribute('aria-hidden', 'true');
  map.getCanvasContainer().appendChild(layer);
  const buttons = new Map<string, HTMLButtonElement>();
  let towns: Shown[] = [];

  const button = (place: Place): HTMLButtonElement => {
    const key = `${place.label}|${place.lat.toFixed(2)}`;
    let node = buttons.get(key);
    if (!node) {
      node = document.createElement('button');
      node.type = 'button';
      node.tabIndex = -1;
      node.innerHTML = '<span></span>';
      (node.firstElementChild as HTMLElement).textContent = short(place.label);
      node.addEventListener('click', (e) => { e.stopPropagation(); closeDrop(); planner.pickPlace(place); });
      layer.appendChild(node);
      buttons.set(key, node);
    }
    return node;
  };

  /** A big landmark if there is room, else a dot with a name, else a dot. */
  const arrange = (): void => {
    if (document.body.classList.contains('on-trip')) {
      layer.hidden = true;
      const ends = planner.places();
      world.setSpots([ends.origin, ends.destination].filter((p): p is Place => p != null).map((p) => ({ ...p, sprite: placeArt(p) })));
      return;
    }
    layer.hidden = false;
    const { origin, destination } = planner.places();
    const picked = [origin, destination].filter((p): p is Place => p != null).map((p) => ({ ...p, art: placeArt(p), rank: -1 }));
    const cities: Shown[] = CITIES.map((c) => ({ ...c, art: LAND[c.label.toLowerCase()] ?? TOWN, rank: 0 }));
    const all = [...picked, ...[...cities, ...towns].filter((c) => !picked.some((p) => same(p, c)))];
    const { clientWidth: w, clientHeight: h } = map.getCanvas();
    const used: number[][] = [];
    const free = (b: number[]): boolean => !used.some((u) => b[0]! < u[2]! && b[2]! > u[0]! && b[1]! < u[3]! && b[3]! > u[1]!);
    const at = all.map((p) => { const q = map.project([p.lon, p.lat]); return { p, x: Math.round(q.x / S) * S, y: Math.round(q.y / S) * S, size: 0 }; })
      .filter((q) => q.x > -40 && q.x < w + 40 && q.y > -20 && q.y < h + 60);
    const box = (q: (typeof at)[number], art: Sprite | null): number[] => {
      const half = Math.max(art ? art.width * S : 0, short(q.p.label).length * 11 + 16) / 2;
      return [q.x - half, q.y - (art ? art.height * S : 8), q.x + half, q.y + 27];
    };
    for (const q of at) {
      if (!q.p.art) continue;
      const b = box(q, q.p.art);
      if (q.p.rank < 0 || free(b)) { q.size = 2; used.push(b); }
    }
    for (const q of at) {
      if (q.size) continue;
      const b = box(q, null);
      if (free(b)) { q.size = 1; used.push(b); } else if (q.p.rank === 0) q.size = 0.5;
    }
    const live = new Set<HTMLButtonElement>();
    const spots: Spot[] = [];
    for (const { p, x, y, size } of at) {
      if (!size) continue;
      const art = size === 2 && p.art ? p.art : DOT;
      spots.push({ sprite: art, lat: p.lat, lon: p.lon });
      const node = button(p);
      live.add(node);
      const role = origin && p.label === origin.label && p.rank < 0 ? ' from' : destination && p.label === destination.label && p.rank < 0 ? ' to' : '';
      node.className = `town${role}${size === 0.5 ? ' tiny' : ''}`;
      node.style.left = `${x}px`;
      node.style.top = `${y + 27}px`;
      node.style.paddingTop = `${size === 2 ? art.height * S : 12}px`;
    }
    for (const [key, node] of buttons) if (!live.has(node)) { node.remove(); buttons.delete(key); }
    world.setSpots(spots);
    const spot = (p: Place | null): Spot | null => (p ? { sprite: DOT, lat: p.lat, lon: p.lon } : null);
    world.setHop(spot(origin), spot(destination));
  };

  /** Real town names, straight from the map's own data. */
  const readTowns = (): void => {
    if (map.getZoom() < 5) { towns = []; return; }
    const seen = new Set<string>();
    const limit = map.getZoom() < 6.5 ? ['city'] : map.getZoom() < 9 ? ['city', 'town'] : ['city', 'town', 'village'];
    const found: Shown[] = [];
    for (const f of map.querySourceFeatures('world', { sourceLayer: 'place' })) {
      const kind = String(f.properties['class'] ?? '');
      const label = f.properties['name:en'] ?? f.properties['name:latin'] ?? f.properties['name'];
      if (!limit.includes(kind) || typeof label !== 'string' || !label || f.geometry.type !== 'Point' || seen.has(label)) continue;
      const [lon, lat] = f.geometry.coordinates as [number, number];
      if (!inIndia(lon, lat) || CITIES.some((c) => same(c, { label, lat, lon }))) continue;
      seen.add(label);
      found.push({ label, lat, lon, art: null, rank: 100 * limit.indexOf(kind) + (Number(f.properties['rank']) || 50) });
    }
    towns = found.sort((a, b) => a.rank - b.rank).slice(0, 70);
  };

  /* Tap anywhere: drop a pin and say what it is for. */
  let drop: maplibregl.Marker | null = null;
  const closeDrop = (): void => { drop?.remove(); drop = null; };
  map.on('click', (e) => {
    const was = drop != null;
    closeDrop();
    if (was || document.body.classList.contains('on-trip')) return;
    const { lat, lng } = e.lngLat.wrap();
    const place = { label: `Pin at ${lat.toFixed(4)}, ${lng.toFixed(4)}`, lat: Number(lat.toFixed(5)), lon: Number(lng.toFixed(5)) };
    const node = document.createElement('div');
    node.className = 'drop';
    node.innerHTML = '<button type="button" class="b">start here</button><button type="button" class="b">go here</button>';
    node.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', (event) => {
      event.stopPropagation();
      closeDrop();
      planner.pickPlace(place, i ? 'destination' : 'origin');
    }));
    drop = new maplibregl.Marker({ element: node, anchor: 'bottom', offset: [0, -6] }).setLngLat([lng, lat]).addTo(map);
  });

  map.on('move', arrange);
  map.on('resize', arrange);
  map.on('idle', () => { readTowns(); arrange(); });
  planner.onPlaces(arrange);
  // A trip appearing or leaving changes what the map shows.
  let onTrip = document.body.classList.contains('on-trip');
  new MutationObserver(() => {
    const now = document.body.classList.contains('on-trip');
    if (now === onTrip) return;
    onTrip = now;
    closeDrop();
    arrange();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  arrange();
}
