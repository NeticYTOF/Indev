/**
 * OSRM routing client (free demo server, no API key).
 * Returns driving routes with full geometry for corridor sampling: the
 * fastest route, plus (when asked) OSRM's alternatives, so a planner can
 * move to another road route instead of dead-ending on one.
 */
import type { Coords } from './geo.js';
import { setTimeout as wait } from 'node:timers/promises';

export const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';

/** OSRM serves at most three routes per request (fastest + 2 alternatives). */
export const MAX_ROUTE_ALTERNATIVES = 3;

export class RouterError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RouterError';
  }
}

export interface RouteResult {
  distanceKm: number;
  durationMin: number;
  geometry: Coords[];
}

export interface RouterClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
}

export interface RouteCandidateOptions {
  retries?: number;
  /**
   * How many routes to request in total, fastest first (1-3). 1 keeps the
   * historical single-route wire request byte-identical.
   */
  alternatives?: number;
}

interface OsrmRoute {
  distance: number; // meters
  duration: number; // seconds
  geometry: { coordinates: [number, number][] };
}

interface OsrmResponse {
  code: string;
  message?: string;
  routes?: OsrmRoute[];
}

/** Reject a payload that is not a usable route before it can be planned on. */
function parseOsrmRoute(r: OsrmRoute | undefined): RouteResult | null {
  const coordinates = r?.geometry?.coordinates;
  if (
    !r || !Number.isFinite(r.distance) || r.distance < 0 ||
    !Number.isFinite(r.duration) || r.duration < 0 ||
    !Array.isArray(coordinates) || coordinates.length < 2 ||
    coordinates.some((point) => !Array.isArray(point) || point.length < 2 ||
      !Number.isFinite(point[0]) || Math.abs(point[0]) > 180 ||
      !Number.isFinite(point[1]) || Math.abs(point[1]) > 90)
  ) {
    return null;
  }
  return {
    distanceKm: r.distance / 1000,
    durationMin: r.duration / 60,
    geometry: coordinates.map(([lon, lat]) => ({ lat, lon })),
  };
}

export class OsrmRouter {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;

  constructor(opts: RouterClientOptions = {}) {
    this.base = (opts.baseUrl ?? DEFAULT_OSRM_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.retries = opts.retries ?? 2;
  }

  /** Fastest driving route between two points, with optional ordered stopovers. */
  async route(
    origin: Coords,
    destination: Coords,
    signal?: AbortSignal,
    via: readonly Coords[] = [],
    options: { retries?: number } = {},
  ): Promise<RouteResult> {
    const [primary] = await this.routeCandidates(origin, destination, signal, via, options);
    return primary as RouteResult;
  }

  /**
   * The fastest route plus OSRM's alternatives, fastest first (at most
   * MAX_ROUTE_ALTERNATIVES). Alternatives are requested only for an A-B
   * trip: OSRM resolves alternatives per leg, so a trip with ordered
   * stopovers keeps the single fastest route.
   */
  async routeCandidates(
    origin: Coords,
    destination: Coords,
    signal?: AbortSignal,
    via: readonly Coords[] = [],
    options: RouteCandidateOptions = {},
  ): Promise<RouteResult[]> {
    signal?.throwIfAborted();
    if (
      !Array.isArray(via) || via.length > 5 ||
      via.some(c => !c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon) ||
        Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180)
    ) throw new RouterError('InvalidWaypoints', 'Via must be 0-5 valid coordinates');
    const requested = options.alternatives ?? 1;
    if (!Number.isSafeInteger(requested) || requested < 1) {
      throw new RouterError('InvalidAlternatives', 'alternatives must be a positive integer');
    }
    const wanted = Math.min(requested, MAX_ROUTE_ALTERNATIVES);
    const coord = (c: Coords) => `${c.lon.toFixed(6)},${c.lat.toFixed(6)}`;
    const host = `${this.base}/route/v1/driving/`;
    const alternatives = wanted > 1 && via.length === 0 ? `&alternatives=${wanted}` : '';
    const url =
      `${host}${[origin, ...via, destination].map(coord).join(';')}` +
      `?overview=full&geometries=geojson${alternatives}`;
    const retryLimit = options.retries === undefined ? this.retries : options.retries;
    if (!Number.isSafeInteger(retryLimit) || retryLimit < 0) {
      throw new RouterError('InvalidRetries', 'Router retry override must be a nonnegative integer');
    }
    const json = await this.getJson<OsrmResponse>(url, signal, retryLimit);
    signal?.throwIfAborted();
    if (json.code !== 'Ok' || !json.routes || json.routes.length === 0) {
      throw new RouterError(json.code ?? 'Unknown', `No route: ${json.message ?? json.code}`);
    }
    const parsed: RouteResult[] = [];
    for (const [index, raw] of json.routes.entries()) {
      const route = parseOsrmRoute(raw);
      if (route) { parsed.push(route); continue; }
      // A successful HTTP/code status is not proof of a usable route.
      // The FASTEST route must be valid: reject the whole payload before
      // corridor scanning or plan claims. A malformed alternative is
      // dropped, since a usable fastest route is still evidence.
      if (index === 0) {
        throw new RouterError('InvalidResponse', 'Routing response contained invalid distance, duration or geometry');
      }
    }
    if (parsed.length === 0) {
      throw new RouterError('InvalidResponse', 'Routing response contained no usable route');
    }
    return parsed.slice(0, wanted);
  }

  private async getJson<T>(url: string, signal?: AbortSignal, retryLimit = this.retries): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retryLimit; attempt++) {
      signal?.throwIfAborted();
      if (attempt > 0) {
        // The run deadline also cancels retry waits, not only active fetches.
        const base = 250 * 2 ** Math.min(attempt, 4);
        await wait(Math.min(Math.random() * base, 4_000) + 100, undefined, { signal });
      }
      signal?.throwIfAborted();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await this.fetchImpl(url, { signal: controller.signal });
        signal?.throwIfAborted();
        if (!res.ok) {
          lastError = new RouterError(`HTTP ${res.status}`, `OSRM HTTP ${res.status}`);
          continue;
        }
        const json = (await res.json()) as T;
        signal?.throwIfAborted();
        return json;
      } catch (err) {
        // An expired per-request timeout can retry. An outer run abort cannot.
        signal?.throwIfAborted();
        lastError = err;
        continue;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    throw lastError instanceof Error ? lastError : new RouterError('Network', 'routing failed');
  }
}
