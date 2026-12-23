/**
 * Shared route-attempt helpers for BOTH planning engines.
 *
 * A plan used to dead-end when the fastest road route could not be charged.
 * Both engines now take a list of candidate routes (fastest first) and drop
 * one only on a verdict about THAT route's own chargers. These helpers keep
 * the labels, the warning line and the aggregate failure identical between
 * the rules-only planner and the AI/selective run.
 */
import type { RouteAttempt, TripPlan } from './plan-types.js';
import type { OsrmRouter, RouteResult } from './router.js';

/** Failure codes that are a verdict on the ROAD ROUTE, so another road
 *  route is worth trying. Every other code (not_determined, network,
 *  throttled, budget, deadline, candidate holes, AI provider) says nothing
 *  about this route's chargers and must never trigger a route change. */
export const ROUTE_VERDICT_CODES: ReadonlySet<string> = new Set(['infeasible', 'no_route']);

export function routeAttemptLabel(index: number, total: number): string {
  return index === 0 ? 'fastest route' : `alternative route ${index + 1} of ${total}`;
}

export function formatRouteMinutes(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  return `${Math.floor(whole / 60)} h ${String(whole % 60).padStart(2, '0')} min`;
}

/** One plain warning line naming the routes dropped and the one used. */
export function announceRouteChange(
  plan: Pick<TripPlan, 'warnings'>,
  attempts: readonly RouteAttempt[],
): void {
  const used = attempts.find((a) => a.outcome === 'used');
  const dropped = attempts.filter((a) => a.outcome !== 'used');
  if (!used || dropped.length === 0) return;
  const tried = dropped.map((a) =>
    `${a.label} (${Math.round(a.distanceKm)} km) could not be charged: ${a.reason ?? 'no usable charger'}`,
  );
  plan.warnings.unshift(
    `Route changed: ${tried.join('; ')}. This plan uses ${used.label} ` +
    `(${Math.round(used.distanceKm)} km, ${formatRouteMinutes(used.durationMin)}).`,
  );
}

/** Terminal failure message after every affordable road route was tried. */
export function aggregateRouteFailureMessage(
  origin: { label: string },
  destination: { label: string },
  attempts: readonly RouteAttempt[],
): { message: string; code: 'infeasible' | 'no_route' } {
  const code = attempts.every((a) => a.outcome === 'no_route') ? 'no_route' : 'infeasible';
  const detail = attempts
    .map((a) => `${a.label} (${Math.round(a.distanceKm)} km): ${a.reason ?? a.outcome}`)
    .join(' | ');
  return {
    message: `None of the ${attempts.length} road routes between ${origin.label} and ` +
      `${destination.label} could be charged. ${detail}`,
    code,
  };
}

/**
 * Candidate routes for one run, fastest first: OSRM's alternatives when the
 * client offers them (one routing request), otherwise the historical single
 * route. A duck-typed router double without `routeCandidates` keeps the old
 * single-route path, which is what every fixture uses.
 */
export async function routeCandidatesFor(
  router: OsrmRouter,
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  via: readonly { label: string; lat: number; lon: number }[],
  signal: AbortSignal | undefined,
  alternatives: number,
): Promise<RouteResult[]> {
  const candidates = router as OsrmRouter & { routeCandidates?: OsrmRouter['routeCandidates'] };
  const usable = (r: RouteResult | undefined): r is RouteResult =>
    !!r && Number.isFinite(r.distanceKm) && r.distanceKm > 0 &&
    Array.isArray(r.geometry) && r.geometry.length >= 2;
  const wanted = Number.isSafeInteger(alternatives) && alternatives > 0 ? alternatives : 1;
  if (typeof candidates.routeCandidates === 'function') {
    const list = await candidates.routeCandidates(
      origin, destination, signal, via, { alternatives: wanted },
    );
    const clean = (Array.isArray(list) ? list : []).filter(usable);
    if (clean.length > 0) return clean.slice(0, wanted);
  }
  return [await router.route(origin, destination, signal, via)];
}
