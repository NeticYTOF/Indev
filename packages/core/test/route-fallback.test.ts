/**
 * Route fallback: when a road route cannot be charged, the planner moves to
 * the next road route the router returned instead of dead-ending the plan,
 * and it says which routes it dropped and why.
 *
 * Every fixture here is offline: a duck-typed router double supplies the
 * candidate routes and a duck-typed Statiq double supplies live-shaped
 * markers/details. No network, no persisted data.
 */
import { describe, expect, it } from 'vitest';
import { planTrip, PlanningError } from '../src/planner.js';
import type { PlanOptions } from '../src/plan-types.js';
import type { OsrmRouter, RouteCandidateOptions, RouteResult } from '../src/router.js';
import type { StatiqClient } from '../src/statiq.js';
import type { StatiqDetailsResponse, StatiqMarkersResponse, StatiqStationDetail } from '../src/types.js';
import type { Coords } from '../src/geo.js';

const KM_PER_DEG = 111.19492664455873;

/** Straight north-south line at a fixed longitude, sampled every ~5 km. */
function line(lon: number, fromKm: number, toKm: number): Coords[] {
  const steps = Math.max(2, Math.ceil((toKm - fromKm) / 5));
  return Array.from({ length: steps + 1 }, (_, i) => ({
    lat: (fromKm + (toKm - fromKm) * i / steps) / KM_PER_DEG,
    lon,
  }));
}

function lengthKm(points: readonly Coords[]): number {
  let km = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Coords, b = points[i] as Coords;
    km += Math.hypot((b.lat - a.lat) * KM_PER_DEG, (b.lon - a.lon) * KM_PER_DEG);
  }
  return km;
}

function routeOf(geometry: Coords[], durationMin = 0): RouteResult {
  return { distanceKm: lengthKm(geometry), durationMin: durationMin || lengthKm(geometry), geometry };
}

/** Route A: one straight line. Route B: shares the first 200 km, then runs
 *  11 km east of A for the rest - so early stations are shared evidence and
 *  later ones exist only on B. */
function routeA(totalKm = 700): RouteResult {
  return routeOf(line(0, 0, totalKm));
}
function routeB(): RouteResult {
  const shared = line(0, 0, 200);
  const eastward = [{ lat: 200 / KM_PER_DEG, lon: 0.1 }];
  return routeOf([...shared, ...eastward, ...line(0.1, 200, 700)]);
}

function routerDouble(routes: RouteResult[], log?: { calls: number; alternatives: number[] }): OsrmRouter {
  return {
    async routeCandidates(
      from: Coords, to: Coords, _signal?: AbortSignal, _via: readonly Coords[] = [],
      options: RouteCandidateOptions = {},
    ): Promise<RouteResult[]> {
      if (log) { log.calls += 1; log.alternatives.push(options.alternatives ?? 1); }
      // A trip with stopovers keeps the single fastest route (OSRM resolves
      // alternatives per leg), matching the real client.
      const wanted = _via.length > 0 ? 1 : Math.min(options.alternatives ?? 1, routes.length);
      void from; void to;
      return routes.slice(0, wanted);
    },
    // Leg certification for the final selected sequence.
    async route(from: Coords, to: Coords): Promise<RouteResult> {
      const km = Math.hypot((to.lat - from.lat) * KM_PER_DEG, (to.lon - from.lon) * KM_PER_DEG);
      const steps = Math.max(2, Math.ceil(km / 5));
      const geometry = Array.from({ length: steps + 1 }, (_, i) => ({
        lat: from.lat + (to.lat - from.lat) * i / steps,
        lon: from.lon + (to.lon - from.lon) * i / steps,
      }));
      return { distanceKm: km, durationMin: km, geometry };
    },
  } as unknown as OsrmRouter;
}

interface Spec { id: number; km: number; lon: number; broken?: boolean }

function detail(s: Spec): StatiqStationDetail {
  return {
    stationId: s.id, name: `Statiq ${s.km}`, lat: s.km / KM_PER_DEG, lon: s.lon,
    address: null, area: null, city: null, landmark: null, hours: '00:00 To 23:59', openText: 'Open Now',
    rating: null, reviewCount: null, accessType: 'public', navUrl: '', stationUrl: '', imageUrl: null,
    amenities: [], stepsToReach: null, summary: null,
    chargers: [{
      chargerId: s.id * 10, name: 'DC', type: 'DC', kw: 60, pricePerKwh: 20, currency: 'INR', lastUsedOn: null,
      connectors: [{
        displayId: 1, connectorId: s.id * 100, type: 'CCS-2',
        status: s.broken ? 'faulted' : 'available', available: !s.broken, note: null,
      }],
    }],
  } as unknown as StatiqStationDetail;
}

function statiqDouble(specs: Spec[], opts: { detailsThrow?: boolean } = {}) {
  const looked: number[] = [];
  let markersCalls = 0;
  const byId = new Map(specs.map((s) => [s.id, detail(s)]));
  const client = {
    markers: async (lat: number, lon: number): Promise<StatiqMarkersResponse> => {
      markersCalls += 1;
      const stations = specs
        .filter((s) => Math.hypot((s.km / KM_PER_DEG - lat) * KM_PER_DEG, (s.lon - lon) * KM_PER_DEG) <= 13)
        .map((s) => ({
          stationId: s.id, name: `Statiq ${s.km}`, lat: s.km / KM_PER_DEG, lon: s.lon,
          address: null, accessType: 1, isCommunityListed: false, stationUrl: '',
        }));
      return { ok: true, live: true, retained: false, source: 'test', count: stations.length, stations };
    },
    detailsWithMeta: async (id: number): Promise<{ response: StatiqDetailsResponse; fetchedAt: Date }> => {
      looked.push(id);
      if (opts.detailsThrow) throw new Error('details unavailable');
      return {
        response: { ok: true, live: true, retained: false, source: 'test', station: byId.get(id) ?? null },
        fetchedAt: new Date(),
      };
    },
  } as unknown as StatiqClient;
  return { client, looked, markersCalls: () => markersCalls };
}

/** Run a plan that must fail, and hand back its typed planning error. */
async function failure(pending: Promise<unknown>): Promise<PlanningError> {
  try {
    await pending;
  } catch (err) {
    return err as PlanningError;
  }
  throw new Error('expected the plan to fail');
}

const O = { label: 'Origin', lat: 0, lon: 0 };
const D = { label: 'Destination', lat: 700 / KM_PER_DEG, lon: 0 };

describe('route fallback', () => {
  it('moves to the next road route when the fastest route has no usable charger', async () => {
    // Fastest route runs 0.5 deg east of every station: nothing on it.
    const fastest = routeOf(line(0.5, 0, 700));
    const alt = routeA();
    const specs: Spec[] = Array.from({ length: 33 }, (_, i) => ({ id: i + 1, km: (i + 1) * 20, lon: 0 }));
    const statiq = statiqDouble(specs);
    const plan = await planTrip(
      { router: routerDouble([fastest, alt]), statiq: statiq.client },
      O, D,
    );
    expect(plan.stops.length).toBeGreaterThan(0);
    // The plan runs on the alternative geometry, not the dead-end one.
    expect(plan.geometry[0]?.lon).toBeCloseTo(0, 6);
    expect(plan.routeCandidates).toEqual([
      expect.objectContaining({ index: 1, label: 'fastest route', outcome: 'no_route' }),
      expect.objectContaining({ index: 2, label: 'alternative route 2 of 2', outcome: 'used' }),
    ]);
    expect(plan.warnings[0]).toMatch(/^Route changed: fastest route .* could not be charged:/);
    expect(plan.warnings[0]).toContain('This plan uses alternative route 2 of 2');
  });

  it('reports every route and why when no road route can be charged', async () => {
    const fastest = routeOf(line(0.5, 0, 700));
    const alt = routeOf(line(0.7, 0, 720));
    const statiq = statiqDouble([{ id: 1, km: 300, lon: 0 }]);
    const err = await failure(planTrip(
      { router: routerDouble([fastest, alt]), statiq: statiq.client },
      O, D,
    ));
    expect(err).toBeInstanceOf(PlanningError);
    expect(err.code).toBe('no_route');
    expect(err.message).toContain('None of the 2 road routes between Origin and Destination could be charged.');
    expect(err.message).toContain('fastest route (700 km)');
    expect(err.message).toContain('alternative route 2 of 2');
  });

  it('keeps the historical single-route verdict when routeAlternatives is 1', async () => {
    const fastest = routeOf(line(0.5, 0, 700));
    const alt = routeA();
    const statiq = statiqDouble([{ id: 1, km: 300, lon: 0 }]);
    const log = { calls: 0, alternatives: [] as number[] };
    const err = await failure(planTrip(
      { router: routerDouble([fastest, alt], log), statiq: statiq.client },
      O, D, { routeAlternatives: 1 } as PlanOptions,
    ));
    expect(err.code).toBe('no_route');
    // No aggregate wrapper, and the second route was never scanned.
    expect(err.message).not.toContain('None of the');
    expect(log.alternatives).toEqual([1]);
    expect(statiq.markersCalls()).toBe(Math.ceil(700 / 12) + 1);
  });

  it('never shops for another route on an incomplete-coverage outcome', async () => {
    // Route A has stations, but their live details are unreachable: that is
    // a coverage hole (not_determined), never a verdict on the road route.
    const fastest = routeA();
    const alt = routeB();
    const specs: Spec[] = Array.from({ length: 33 }, (_, i) => ({ id: i + 1, km: (i + 1) * 20, lon: 0 }));
    const statiq = statiqDouble(specs, { detailsThrow: true });
    const err = await failure(planTrip(
      { router: routerDouble([fastest, alt]), statiq: statiq.client },
      O, D,
    ));
    expect(err.code).toBe('not_determined');
    expect(err.cause).toBe('candidate-holes');
    // Only the fastest route's corridor was scanned.
    expect(statiq.markersCalls()).toBe(Math.ceil(700 / 12) + 1);
  });

  it('reuses live details from the dropped route instead of fetching them twice', async () => {
    // Shared stations for the first 200 km, then B diverges east. A cannot
    // be charged past 200 km; B can.
    const shared: Spec[] = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, km: (i + 1) * 20, lon: 0 }));
    const onlyB: Spec[] = Array.from({ length: 24 }, (_, i) => ({ id: 100 + i, km: 220 + i * 20, lon: 0.1 }));
    const statiq = statiqDouble([...shared, ...onlyB]);
    const plan = await planTrip(
      { router: routerDouble([routeA(), routeB()]), statiq: statiq.client },
      O, D,
    );
    expect(plan.stops.length).toBeGreaterThan(0);
    expect(plan.routeCandidates?.map((a) => a.outcome)).toEqual(['infeasible', 'used']);
    expect(plan.routeCandidates?.[0]?.reason).toMatch(/No usable charger within 300 km past the 200 km mark/);
    // 34 distinct stations, each looked up once - never 10 again on retry.
    expect(statiq.looked).toHaveLength(34);
    expect(new Set(statiq.looked).size).toBe(34);
  });
});
