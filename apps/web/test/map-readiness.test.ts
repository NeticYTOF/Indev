import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';

const mapTestState = vi.hoisted(() => ({
  markers: [] as Array<{ element: { className: string; attributes: Record<string, string> }; removed: boolean }>,
}));

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: vi.fn(),
  Marker: class {
    element: { className: string; attributes: Record<string, string> };
    removed = false;

    constructor(opts: { element: { className: string; attributes: Record<string, string> } }) {
      this.element = opts.element;
    }
    setLngLat() { return this; }
    addTo() { mapTestState.markers.push(this); return this; }
    remove() { this.removed = true; }
  },
  LngLatBounds: class {
    constructor(_a: unknown, _b: unknown) {}
    extend() { return this; }
  },
}));

import { clearTrip, drawTrip } from '../src/map.js';

class FakeElement {
  className = '';
  innerHTML = '';
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
}

function mapHarness() {
  let ready = false;
  const listeners = new Map<string, Array<() => void>>();
  const sources = new Map<string, unknown>();
  const layers = new Map<string, { id: string }>();
  const addSource = vi.fn((id: string, source: unknown) => { sources.set(id, source); });
  const addLayer = vi.fn((layer: { id: string }) => { layers.set(layer.id, layer); });
  const fitBounds = vi.fn();
  const map = {
    isStyleLoaded: () => ready,
    on: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => sources.get(id),
    addSource,
    addLayer,
    removeLayer: (id: string) => { layers.delete(id); },
    removeSource: (id: string) => { sources.delete(id); },
    fitBounds,
    getContainer: () => ({ clientHeight: 570 }),
  };
  return {
    map: map as unknown as MapLibreMap,
    sources,
    layers,
    addSource,
    addLayer,
    fitBounds,
    makeReady: () => { ready = true; },
    emit: (event: string) => listeners.get(event)?.forEach((listener) => listener()),
    reloadStyle: () => { ready = false; sources.clear(); layers.clear(); },
    finishReload: () => { ready = true; listeners.get('style.load')?.forEach((listener) => listener()); },
  };
}

const trip = {
  geometry: [[77, 28], [76, 27]] as Array<[number, number]>,
  origin: { label: 'Fixture origin', lat: 28, lon: 77 },
  destination: { label: 'Fixture destination', lat: 27, lon: 76 },
  stops: [],
};

beforeEach(() => {
  mapTestState.markers.length = 0;
  vi.stubGlobal('window', { innerWidth: 1280 });
  vi.stubGlobal('document', { createElement: () => new FakeElement() });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const live = (): typeof mapTestState.markers => mapTestState.markers.filter((m) => !m.removed);

describe('trip drawings do not depend on the map tiles', () => {
  it('draws at once while the style is still loading', () => {
    const state = mapHarness();
    drawTrip(state.map, trip);
    expect(live().map((m) => m.element.attributes['aria-label'])).toEqual(['A: Fixture origin', 'B: Fixture destination']);
    expect(state.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('replaces the previous trip instead of adding to it', () => {
    const state = mapHarness();
    drawTrip(state.map, trip);
    drawTrip(state.map, { ...trip, origin: { label: 'Later origin', lat: 28, lon: 77 } });
    expect(live()).toHaveLength(2);
    expect(live()[0]?.element.attributes['aria-label']).toBe('A: Later origin');
  });

  it('late readiness signals neither duplicate a trip nor move the camera', () => {
    const state = mapHarness();
    drawTrip(state.map, trip);
    state.makeReady();
    state.emit('style.load');
    state.emit('idle');
    expect(mapTestState.markers).toHaveLength(2);
    expect(state.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('a cleared trip stays gone after a style reload', () => {
    const state = mapHarness();
    drawTrip(state.map, trip);
    clearTrip(state.map);
    expect(live()).toHaveLength(0);
    state.reloadStyle();
    state.finishReload();
    state.emit('idle');
    expect(live()).toHaveLength(0);
    // The road is painted, never added to the map style.
    expect(state.addSource).not.toHaveBeenCalled();
    expect(state.addLayer).not.toHaveBeenCalled();
  });
});
