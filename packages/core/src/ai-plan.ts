/**
 * AI plan validation and rebuilding.
 *
 * The AI planner asks an OpenAI-compatible model to pick a stop sequence
 * from the run's candidates (which never carry occupancy). This module makes
 * the AI SAFE: its choice is validated against the same physical rules the
 * greedy planner enforces, then the plan is rebuilt with the exact same
 * number pipeline (finalize/computeTotals). An invalid choice never reaches
 * the user — the base plan is returned with an honest reason instead.
 */
import type { Coords } from './geo.js';
import {
  finalize, computeTotals, PlanningError, resolvePlanOptions,
  type ChosenStop, type PlannerCandidate, type PlanBundle,
} from './planner.js';
import type { PlanOptions, PlanStop, PlanTotals, TripPlan,
  ResolvedPlanOptions } from './plan-types.js';
import { certifyCappedViewChargers } from './plugs.js';
import { socAfterDriving, socRequiredUncapped, type VehicleConfig } from './vehicle.js';
import type { CertifiedRouteLegs } from './route-legs.js';
export interface AiChoice {
  stationIds: number[];
  notes?: string;
}

export type AiValidation =
  | { ok: true; seq: ChosenStop[] }
  | { ok: false; reason: string };

/**
 * Validate an AI-chosen station sequence against the run's candidates and
 * the hard planning rules:
 * - every id must exist among this run's usable candidates
 * - stops must be ordered along the route (strictly increasing chainage)
 * - every leg (incl. detours) must fit inside the max-leg gap
 * - every arrival must honor the minimum-arrival SoC given the minimal
 *   charge policy (charge at stop i = what stop i+1 needs + buffer)
 * - the destination must be reachable from the final stop
 */
export function validateAiChoice(
  bundle: Pick<PlanBundle, 'usableCandidates' | 'route'> & {
    plan: Pick<TripPlan, 'routeDistanceKm'>;
  },
  choice: AiChoice,
  options: PlanOptions,
  vehicle: VehicleConfig,
  certified?: CertifiedRouteLegs,
): AiValidation {
  const fail = (reason: string): AiValidation => ({ ok: false, reason });
  let opts: ResolvedPlanOptions;
  try { opts = resolvePlanOptions(options); } catch (e) {
    return fail(e instanceof Error ? e.message : 'Invalid planning options.');
  }
  const capActive = options.maxChargerKw !== undefined;
  if (capActive && (typeof options.maxChargerKw !== 'number' ||
      !Number.isFinite(options.maxChargerKw) || options.maxChargerKw <= 0)) {
    return fail('maxChargerKw must be a finite positive number.');
  }
  const { usableCandidates, route } = bundle;
  const byId = new Map(usableCandidates.map((c) => [c.candidate.stationId, c]));

  if (!Array.isArray(choice.stationIds)) {
    return fail('The AI returned an invalid station sequence.');
  }

  const picked: PlannerCandidate[] = [];
  for (const id of choice.stationIds) {
    const c = byId.get(id);
    if (!c) return fail(`Station ${id} is not among this run's usable candidates.`);
    picked.push(c);
  }

  // ordered along the route, no duplicates
  let prevChain = -Infinity;
  const seen = new Set<number>();
  for (const c of picked) {
    if (seen.has(c.candidate.stationId)) return fail(`Station ${c.candidate.stationId} appears twice.`);
    seen.add(c.candidate.stationId);
    if (c.candidate.chainageKm <= prevChain) {
      return fail('Stations must follow the route order (origin to destination).');
    }
    prevChain = c.candidate.chainageKm;
  }

  // simulate the whole chain with the minimal-charge policy
  const totalKm = validatedRouteKm(route.geometry, bundle.plan.routeDistanceKm);

  let cursorChain = 0;
  let cursorDetour = 0;
  let soc = opts.startSocPct;
  const seq: ChosenStop[] = [];

  for (const c of picked) {
    if (capActive) {
      const certified = certifyCappedViewChargers(c.view.chargers, opts.maxChargerKw);
      if (certified.status !== 'selected') {
        return fail(`Station ${c.candidate.stationId} has no certified charger within the ${opts.maxChargerKw} kW cap.`);
      }
      const s = certified.selected;
      if (!c.selectedCharger || c.selectedCharger.chargerId !== s.chargerId ||
          c.selectedCharger.kw !== s.kw || c.selectedCharger.pricePerKwh !== s.pricePerKwh) {
        return fail(`Station ${c.candidate.stationId} selection metadata does not match live charger evidence.`);
      }
    }
    const routed = certified?.legs.find((leg) => leg.stationId === c.candidate.stationId);
    const legKm = routed?.distanceKm ??
      c.candidate.chainageKm - cursorChain + cursorDetour + c.candidate.offRouteKm;
    if (legKm > opts.maxLegKm + 1e-6) {
      return fail(`A ${Math.round(legKm)} km leg exceeds the ${opts.maxLegKm} km safe running range.`);
    }
    const depart = soc;
    if (socRequiredUncapped(legKm, opts.minArrivalSocPct, vehicle) > depart + 1e-6) {
      return fail(
        `The battery cannot reach "${c.view.name}" with the required ${Math.round(opts.minArrivalSocPct)}% reserve.`,
      );
    }
    const arrive = socAfterDriving(legKm, depart, vehicle);
    // Full-charge reachability above is a feasibility check, not the
    // planned arrival. Previous stops charge only for this hop + buffer.
    const plannedArrival = seq.length === 0 ? arrive : opts.minArrivalSocPct + 2;
    seq.push({ cand: c, legKm, arriveSocPct: plannedArrival });
    cursorChain = c.candidate.chainageKm;
    cursorDetour = c.candidate.offRouteKm;
    soc = options.targetSoc !== undefined
      ? Math.max(arrive, opts.absoluteMaxSocPct) : opts.absoluteMaxSocPct;
  }

  // final leg to destination
  const finalLegKm = certified?.legs.at(-1)?.distanceKm ?? totalKm - cursorChain + cursorDetour;
  if (finalLegKm > opts.maxLegKm + 1e-6) {
    return fail(`The ${Math.round(finalLegKm)} km final leg exceeds the safe running range.`);
  }
    const departFrom = seq.length > 0 ? soc : opts.startSocPct;
    // The reserve decides whether the trip is possible, as in finalize(); the
    // two points of comfort above it are charged only when there is room.
    const required = socRequiredUncapped(finalLegKm, opts.minArrivalSocPct, vehicle);
    if (departFrom > 100 + 1e-6 || required > departFrom + 1e-6) {
      return fail('The destination is not reachable even after charging at the last stop.');
    }

  return { ok: true, seq };
}

/** Rebuild a full TripPlan from a validated sequence, reusing the exact
 * number pipeline of the greedy planner. */
export function assembleAiPlan(
  bundle: Pick<PlanBundle, 'route'> & { plan: Omit<TripPlan, 'stops' | 'totals'> },
  seq: ChosenStop[],
  ai: { applied: true; notes?: string },
  options: PlanOptions,
  vehicle: VehicleConfig,
  certified: CertifiedRouteLegs,
): TripPlan {
  const opts = resolvePlanOptions(options);
  const base = bundle.plan;
  const warnings = [
    ...base.warnings,
    seq.length === 0
      ? `AI selected zero charging stops; code verified the full route satisfies leg and reserve limits${ai.notes ? `: ${String(ai.notes).slice(0, 240)}` : ''}.`
      : `Stop plan adjusted by AI${ai.notes ? `: ${String(ai.notes).slice(0, 240)}` : ''}.`,
  ];
  // The greedy planner validates and totals against cumulative geometry
  // chainage, not the OSRM-reported distance displayed in metadata. AI
  // rebuild must use the same number or final-leg/SoC evidence diverges.
  const totalKm = validatedRouteKm(bundle.route.geometry, base.routeDistanceKm);
  const stops: PlanStop[] = finalize(seq, totalKm, bundle.route, opts, vehicle, warnings, certified);
  const totals: PlanTotals = computeTotals(stops, totalKm, bundle.route, opts, vehicle, certified);
  return {
    ...base,
    stops,
    totals,
    warnings,
    routeDistanceKm: certified.totalDistanceKm,
    routeDurationMin: certified.totalDurationMin,
    geometry: certified.geometry,
  };
}

function validatedRouteKm(geometry: Coords[], fallbackKm: number): number {
  return geometry.length > 0 ? routeLengthKm(geometry) : fallbackKm;
}

function routeLengthKm(geometry: Coords[]): number {
  // exact-enough chain length for validation only
  let total = 0;
  for (let i = 1; i < geometry.length; i++) {
    const a = geometry[i - 1] as Coords;
    const b = geometry[i] as Coords;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLon = ((b.lon - a.lon) * Math.PI) / 180;
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const h =
      Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    total += 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return total;
}

export { PlanningError };
