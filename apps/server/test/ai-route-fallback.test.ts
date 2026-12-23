/**
 * AI-engine route fallback: when the selective (AI) run certifies no feasible
 * plan on the fastest road route, the same request tries ONE alternative road
 * route. The cap matters: every attempt is a full model conversation, so AI
 * mode never walks a third route, and a failure that is not a verdict about
 * the route (provider refusal, protocol, abort) never triggers a retry at all.
 *
 * Offline: fake router, fake Statiq, fake AI transport. No network.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppDeps } from '../src/app.js';
import { AiProviderError, type AiToolCall } from '../src/ai-provider.js';
import {
  CountersStore, OsrmRouter, PhotonGeocoder, StatiqClient, TripsStore,
  type RouteCandidateOptions, type RouteResult,
  type StatiqCharger, type StatiqDetailsResponse, type StatiqMarkersResponse, type StatiqStationDetail,
} from '@indeev/core';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const KM_PER_DEG = 111.32;
const TOTAL_KM = 700;
/** The alternative route runs this far east of the fastest one, so a station
 *  on it sits ~11 km off the fastest route: found by the marker radius, then
 *  rejected by the 5 km corridor band. */
const ALT_LON = 0.1;

interface StationSpec { id: number; chainageKm: number; lon: number }

const stations: StationSpec[] = Array.from({ length: 14 }, (_, i) => ({
  id: 700 + i, chainageKm: 50 * (i + 1), lon: ALT_LON,
}));

function stationDetail(spec: StationSpec): StatiqStationDetail {
  const chargers: StatiqCharger[] = [{
    chargerId: spec.id * 10 + 1, name: `Statiq ${spec.id} DC`, type: 'DC', kw: 60,
    pricePerKwh: 20, currency: 'INR', lastUsedOn: '19/11/2026',
    connectors: [{ displayId: 1, connectorId: spec.id * 100, type: 'CCS-2', status: 'available', available: true, note: null }],
  }];
  return {
    stationId: spec.id, name: `Statiq ${spec.id}`, lat: spec.chainageKm / KM_PER_DEG, lon: spec.lon,
    address: null, area: null, city: null, landmark: null, hours: '00:00 To 23:59', openText: 'Open Now',
    rating: 4.0, reviewCount: 100, accessType: 'public', navUrl: '', stationUrl: '', imageUrl: null,
    amenities: [], stepsToReach: null, chargers, summary: null,
  };
}

function fakeStatiq(specs: StationSpec[]) {
  const details = new Map(specs.map((s) => [s.id, stationDetail(s)]));
  const markerCalls: Array<{ lat: number; lon: number }> = [];
  const client = {
    markers: async (lat: number, lon: number): Promise<StatiqMarkersResponse> => {
      markerCalls.push({ lat, lon });
      const found = specs
        .filter((s) => Math.hypot(
          (s.chainageKm / KM_PER_DEG - lat) * KM_PER_DEG,
          (s.lon - lon) * KM_PER_DEG,
        ) <= 13)
        .map((s) => ({
          stationId: s.id, name: `Statiq ${s.id}`, lat: s.chainageKm / KM_PER_DEG, lon: s.lon,
          address: null, accessType: 1, isCommunityListed: false, stationUrl: '',
        }));
      return { ok: true, live: true, retained: false, source: 'test', count: found.length, stations: found };
    },
    detailsWithMeta: async (id: number): Promise<{ response: StatiqDetailsResponse; fetchedAt: Date }> => ({
      response: { ok: true, live: true, retained: false, source: 'test', station: details.get(id) ?? null },
      fetchedAt: new Date(),
    }),
  } as unknown as StatiqClient;
  return { client, markerCalls };
}

function line(lon: number): RouteResult {
  return {
    distanceKm: TOTAL_KM, durationMin: TOTAL_KM,
    geometry: Array.from({ length: 71 }, (_, i) => ({ lat: (TOTAL_KM / KM_PER_DEG) * (i / 70), lon })),
  };
}

/** Fastest route along lon 0, alternative along ALT_LON. */
function twoRouteRouter(alt = true) {
  const log: Array<number[]> = [];
  const router = {
    routeCandidates: async (
      _from: unknown, _to: unknown, _signal?: AbortSignal,
      via: readonly unknown[] = [], options: RouteCandidateOptions = {},
    ): Promise<RouteResult[]> => {
      const wanted = via.length > 0 ? 1 : Math.min(options.alternatives ?? 1, alt ? 2 : 1);
      log.push([wanted]);
      return [line(0), line(ALT_LON)].slice(0, wanted);
    },
    // Leg certification for the final chosen sequence.
    route: async (from: { lat: number; lon: number }, to: { lat: number; lon: number }): Promise<RouteResult> => {
      const km = Math.hypot((to.lat - from.lat) * KM_PER_DEG, (to.lon - from.lon) * KM_PER_DEG);
      const steps = Math.max(2, Math.ceil(km / 5));
      return {
        distanceKm: km, durationMin: km,
        geometry: Array.from({ length: steps + 1 }, (_, i) => ({
          lat: from.lat + (to.lat - from.lat) * i / steps,
          lon: from.lon + (to.lon - from.lon) * i / steps,
        })),
      };
    },
  } as unknown as OsrmRouter;
  return { router, log };
}

/**
 * The model behaves like the real one per route: with no on-route candidate
 * it reports not_determined; with candidates it asks for two details and then
 * picks them.
 */
const routeAwareAi: AiToolCall = async (messages) => {
  const user = messages.find((m) => m.role === 'user');
  let ids: number[] = [];
  try {
    // The host sends a compact table: {schema, rows:[[stationId, name, ...]]}.
    const payload = JSON.parse(user?.content ?? '{}') as {
      candidates?: { rows?: Array<Array<number | string | null>> };
    };
    ids = (payload.candidates?.rows ?? []).map((row) => Number(row[0]));
  } catch { ids = []; }
  if (ids.length === 0) {
    return {
      content: JSON.stringify({ chosenStationIds: [], status: 'not_determined', notes: 'no candidate on this route' }),
      toolCalls: [],
    };
  }
  const last = messages[messages.length - 1];
  if (last?.role === 'tool') {
    return { content: JSON.stringify({ chosenStationIds: [704, 709], notes: 'two stops on the alternative' }), toolCalls: [] };
  }
  return {
    content: null,
    toolCalls: [{
      id: 'call-1', type: 'function',
      function: { name: 'get_station_details', arguments: JSON.stringify({ ids: [704, 709] }) },
    }],
  };
};

async function makeDeps(overrides: Partial<AppDeps> = {}, alt = true): Promise<AppDeps> {
  const dir = await mkdtemp(join(tmpdir(), 'indeev-ai-route-'));
  tempDirs.push(dir);
  const statiq = fakeStatiq(stations);
  const { router } = twoRouteRouter(alt);
  return {
    createStatiq: () => statiq.client,
    router,
    geocoder: {
      search: async (q: string) => [{ name: q, label: q, lat: 0, lon: 0, city: null, state: null, country: 'India' }],
    } as unknown as PhotonGeocoder,
    trips: new TripsStore({ filePath: join(dir, 'trips.json') }),
    counters: new CountersStore({ filePath: join(dir, 'counters.json') }),
    mock: false,
    ...overrides,
  } as AppDeps;
}

const ORIGIN = { label: 'Origin', lat: 0, lon: 0 };
const DEST = { label: 'Destination', lat: TOTAL_KM / KM_PER_DEG, lon: 0 };
const AI_CFG = { baseUrl: 'https://ai.test/v1', apiKey: 'sk-test', model: 'test-model' };

describe('AI engine route fallback', () => {
  it('tries one alternative road route when the fastest route certifies no plan', async () => {
    const audit: string[] = [];
    let modelTurns = 0;
    const deps = await makeDeps({
      ai: AI_CFG,
      onRunComplete: (outcome) => audit.push(outcome),
      aiToolCall: async (...args: Parameters<AiToolCall>) => {
        modelTurns += 1;
        return await routeAwareAi(...args);
      },
    });
    const app = createApp(deps);
    const res = await app.request('/api/ai/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: ORIGIN, destination: DEST }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as {
      plan: { stops: Array<{ station: { stationId: number } }>; warnings: string[];
        routeCandidates?: Array<{ label: string; outcome: string }> };
      ai: { applied: boolean };
    };
    expect(body.ai.applied).toBe(true);
    expect(body.plan.stops.map((s) => s.station.stationId)).toEqual([704, 709]);
    expect(body.plan.routeCandidates?.map((a) => a.outcome)).toEqual(['infeasible', 'used']);
    expect(body.plan.warnings[0]).toMatch(/^Route changed: fastest route \(700 km\) could not be charged:/);
    expect(body.plan.warnings[0]).toContain('This plan uses alternative route 2 of 2');
    // Two model conversations: the failed fastest route, then the alternative.
    expect(modelTurns).toBeGreaterThan(2);
    // One request, one audited outcome: the request succeeded.
    expect(audit).toEqual(['ok']);
  });

  it('never retries when the failure is not a verdict about the route', async () => {
    let modelTurns = 0;
    const deps = await makeDeps({
      ai: AI_CFG,
      aiToolCall: async () => {
        modelTurns += 1;
        throw new AiProviderError('insufficient credits', 'http', 402);
      },
    });
    const app = createApp(deps);
    const res = await app.request('/api/ai/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: ORIGIN, destination: DEST }),
    });
    expect(res.status).toBe(422);
    const body = await res.json() as { code: string; cause?: string; error?: string };
    expect(body.code).toBe('not_determined');
    // A provider refusal says nothing about the road route: exactly one attempt.
    expect(modelTurns).toBe(1);
    expect(body.error).not.toContain('Road routes tried');
  });

  it('plans on the fastest route alone when the router offers no alternative', async () => {
    const deps = await makeDeps({ ai: AI_CFG, aiToolCall: routeAwareAi }, false);
    const app = createApp(deps);
    const res = await app.request('/api/ai/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: ORIGIN, destination: DEST }),
    });
    // No alternative exists, so the honest outcome is the unchanged failure.
    expect(res.status).toBe(422);
    const body = await res.json() as { code: string; error: string };
    expect(body.code).toBe('not_determined');
    expect(body.error).not.toContain('None of the');
  });
});
