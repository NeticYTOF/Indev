import { describe, expect, it } from 'vitest';
import { haversineKm, resolveVehicle, type Coords } from '@indeev/core';
import { runSelective } from '../src/selective-run.js';

/** 325 km on a full charge: 3.25 km per point, so 95% covers 276 km above a
 *  10% reserve, 270 km above 12%, and 100% covers 292 km. */
const vehicle = () => resolveVehicle({ realWorldRangeKm: 325 });
const KM_PER_DEG = 111.195;
const at = (km: number): Coords => ({ lat: km / KM_PER_DEG, lon: 0 });

interface Message { role: string; content: string | null }
type Reply = { content: string | null; toolCalls: unknown[] };

function detail(stationId: number, km: number, extra: Record<string, unknown> = {}) {
  return {
    stationId, name: `Charger ${stationId}`, ...at(km),
    address: null, area: null, city: null, landmark: null,
    hours: '00:00 To 23:59', openText: 'Open Now', rating: null, reviewCount: null,
    accessType: 'public', navUrl: '', stationUrl: '', imageUrl: null,
    amenities: [], stepsToReach: null,
    chargers: [{ chargerId: stationId * 10, name: '60 kW DC', type: 'DC', kw: 60, pricePerKwh: 20,
      currency: 'INR', lastUsedOn: null,
      connectors: [{ displayId: 1, connectorId: stationId * 10 + 1, type: 'CCS-2',
        status: 'available', available: true, note: null }] }],
    summary: null, ...extra,
  };
}

/** A straight road north; `extraKm` makes one real leg longer than the map suggests. */
function trip(input: {
  stationsKm: Record<number, number>; totalKm: number;
  replies: (turn: number, messages: Message[]) => Reply;
  extraKm?: (from: Coords, to: Coords) => number;
  details?: Record<number, Record<string, unknown>>;
  planOptions?: Record<string, unknown>; customRequest?: string;
}) {
  const turns: Message[][] = [];
  const specs = Object.entries(input.stationsKm).map(([id, km]) => ({ id: Number(id), km }));
  const run = runSelective({
    ai: { baseUrl: 'https://ai.test/v1', apiKey: 'k', model: 'm' },
    aiToolCall: (async (messages: Message[]) => {
      turns.push(messages.map((m) => ({ ...m })));
      return input.replies(turns.length, messages);
    }) as never,
    router: { route: async (from: Coords, to: Coords) => {
      const distanceKm = haversineKm(from, to) + (input.extraKm?.(from, to) ?? 0);
      return { distanceKm, durationMin: distanceKm, geometry: [from, to] };
    } } as never,
    statiq: {
      markers: async () => ({ ok: true, live: true, retained: false, source: 'test', count: specs.length,
        stations: specs.map(({ id, km }) => ({ stationId: id, name: `Charger ${id}`, ...at(km),
          address: null, accessType: 1, isCommunityListed: false, stationUrl: '' })) }),
      detailsWithMeta: async (id: number) => ({
        response: { ok: true, live: true, retained: false, source: 'test',
          station: detail(id, input.stationsKm[id] as number, input.details?.[id]) },
        fetchedAt: new Date(),
      }),
    } as never,
    origin: { label: 'A', ...at(0) }, destination: { label: 'B', ...at(input.totalKm) }, via: [],
    resolved: vehicle(), planOptions: input.planOptions ?? {}, customRequest: input.customRequest,
    budget: { deadlineMs: 600_000, maxUpstreamCalls: 100 },
  });
  return { run, turns };
}
const check = (...ids: number[]): Reply => ({ content: null, toolCalls: [{ id: `c${ids.join('-')}`,
  type: 'function', function: { name: 'get_station_details', arguments: JSON.stringify({ ids }) } }] });
const choose = (ids: number[], notes?: string): Reply =>
  ({ content: JSON.stringify({ chosenStationIds: ids, ...(notes ? { notes } : {}) }), toolCalls: [] });

describe('AI mode uses the same battery rules as the normal planner', () => {
  it('accepts a last leg that lands on the reserve itself', async () => {
    const { run } = trip({ stationsKm: { 1: 200 }, totalKm: 474,
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    const { plan } = await run;
    expect(plan.stops.map((s) => s.station.stationId)).toEqual([1]);
    expect(plan.stops[0]?.leaveSocPct).toBeLessThanOrEqual(95);
    expect(plan.totals.finalSocPct).toBeGreaterThanOrEqual(10);
  });

  it('tops up past 95% only when the trip needs it, and tells the AI so', async () => {
    const { run, turns } = trip({ stationsKm: { 1: 200 }, totalKm: 485,
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    const { plan } = await run;
    expect(plan.stops[0]?.leaveSocPct).toBeGreaterThan(95);
    expect(plan.totals.finalSocPct).toBeGreaterThanOrEqual(10);
    const brief = JSON.parse(String(turns[0]?.[1]?.content)) as { limits: { absoluteMaxSocPct: number } };
    expect(brief.limits.absoluteMaxSocPct).toBe(100);
  });

  it('never tops up past a charge limit the driver set', async () => {
    const { run } = trip({ stationsKm: { 1: 200 }, totalKm: 485, planOptions: { targetSoc: 90 },
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    await expect(run).rejects.toThrow(/not reachable/);
  });

  it('keeps the usual 95% limit when some chain of chargers works with it', async () => {
    const { run, turns } = trip({ stationsKm: { 1: 200, 2: 300 }, totalKm: 485,
      replies: (turn) => turn === 1 ? check(1, 2) : choose([1, 2]) });
    await run;
    const brief = JSON.parse(String(turns[0]?.[1]?.content)) as { limits: { absoluteMaxSocPct: number } };
    expect(brief.limits.absoluteMaxSocPct).toBe(95);
  });

  it('lets the AI choose again when the real road is longer than the map suggested', async () => {
    const nearStart = (p: Coords) => haversineKm(p, at(150)) < 1;
    const { run, turns } = trip({ stationsKm: { 1: 150, 2: 200 }, totalKm: 420,
      extraKm: (from) => nearStart(from) ? 60 : 0,
      replies: (turn) => turn === 1 ? check(1, 2) : choose(turn === 2 ? [1] : [2]) });
    const { plan } = await run;
    expect(plan.stops.map((s) => s.station.stationId)).toEqual([2]);
    expect(turns).toHaveLength(3);
    expect(String(turns[2]?.at(-1)?.content)).toMatch(/330 km/);
  });
});

describe('custom instructions in AI mode', () => {
  it('puts the driver\'s request ahead of the default preferences', async () => {
    const { run, turns } = trip({ stationsKm: { 1: 200 }, totalKm: 400, customRequest: 'only stops with a cafe',
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    await run;
    expect(JSON.parse(String(turns[0]?.[1]?.content))).toMatchObject({ request: 'only stops with a cafe' });
    const system = String(turns[0]?.[0]?.content);
    expect(system).toMatch(/follow "request" ahead of/i);
    expect(system).toMatch(/say in notes/i);
  });

  it('shows the AI the cafes, washrooms and ratings the request is about', async () => {
    const { run, turns } = trip({ stationsKm: { 1: 200 }, totalKm: 400,
      details: { 1: { amenities: ['Cafe', 'Restroom'], rating: 4.4, reviewCount: 31 } },
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    await run;
    const reply = JSON.parse(String(turns[1]?.at(-1)?.content)) as { facts: unknown[] };
    expect(reply.facts[0]).toMatchObject({ amenities: ['Cafe', 'Restroom'], rating: 4.4, reviewCount: 31 });
  });

  it('marks missing amenities and rating as unknown, never as absent', async () => {
    const { run, turns } = trip({ stationsKm: { 1: 200 }, totalKm: 400,
      replies: (turn) => turn === 1 ? check(1) : choose([1]) });
    await run;
    const fact = (JSON.parse(String(turns[1]?.at(-1)?.content)) as {
      facts: Array<{ amenities: unknown; rating: unknown; unknowns: string[] }>;
    }).facts[0];
    expect(fact).toMatchObject({ amenities: null, rating: null });
    expect(fact?.unknowns).toEqual(expect.arrayContaining(['amenities', 'rating']));
  });
});
