import { hasFreshProvenance } from './provenance.js';
/**
 * Charging stop planner.
 *
 * Strategy (per spec):
 * - Fewest charging stops: jump to the farthest reachable station within a
 *   300 km gap, preferring 250-300 km legs.
 * - Minimal charging: each stop charges just enough for the next hop plus a
 *   safety buffer, so arrival SoC stays low and time is not wasted.
 * - Do not detour far for a preferred charger: stations beyond
 *   `primaryDetourKm` off-route are used only if the primary band fails.
 * - Exhaustive candidate coverage (owner directive): every unique
 *   candidate in both detour bands is checked, via ordered bulk batches
 *   when the client supports them or individual per-station lookups for
 *   legacy doubles - never window/candidate pruning. Batch/ch concurrency
 *   never removes upstream pacing.
 * - Brand preference Statiq > Tata > BPCL > HP > others breaks ties only
 *   inside a small chainage cluster, never at the cost of an extra stop.
 * - Charger data is fetched live during this run and never persisted.
 */
import { cumulativeKm, type Coords } from './geo.js';
import { scanCorridor, type CorridorCandidate } from './corridor.js';
import { certifyCappedCharger, classifyPlug, connectorSlug, faultNoteWarning, reliesOnFaultNotedPlugs, summarizeCcs2, type Ccs2Summary } from './plugs.js';
import { detectBrand } from './brands.js';
import { pMap } from './utils.js';
import { chargeTimeMin, kwhForSocDelta, socAfterDriving,
  socAfterDrivingUncapped, socRequiredUncapped, usableKwh, HARIER_EV_75, type VehicleConfig } from './vehicle.js';
import { RouterError, type OsrmRouter, type RouteResult } from './router.js';
import { CORRIDOR_STEP_KM } from './corridor.js';
import { announceRouteChange, aggregateRouteFailureMessage, routeAttemptLabel,
  routeCandidatesFor, ROUTE_VERDICT_CODES } from './route-attempts.js';
import { isAbortLike, StatiqRunFatalError, type StatiqClient } from './statiq.js';
import { UpstreamBudget, UpstreamRunStoppedError } from './upstream-budget.js';
import { estimateRunWork } from './work-estimate.js';
import { certifySelectedRouteLegs, RouteCertificationError,
  type CertifiedRouteLeg, type CertifiedRouteLegs } from './route-legs.js';
import type { StatiqStationDetail } from './types.js';
import {
  createProviderFailureCollector,
  type ProviderCallContext,
  type ProviderFailureCode,
  type ProviderFailureCollector,
} from './provider-failure.js';
import { resolveVehicle, type ResolvedVehicle } from './vehicle-catalog.js';
import {
  DEFAULT_PLAN_OPTIONS,
  type PlaceRef,
  type RouteAttempt,
  type PlanCandidate,
  type PlanOptions, type ResolvedPlanOptions,
  type PlanRunBudget,
  type PlanSelectedCharger,
  type PlanStatus,
  type PlanStop,
  type PlanTotals,
  type PlanVehicleMeta,
  type StationLiveView,
  type TripPlan,
  type RunCoverageSnapshot,
} from './plan-types.js';

export interface PlannerDeps {
  router: OsrmRouter;
  statiq: StatiqClient;
  vehicle?: VehicleConfig;
  /** Resolved vehicle to stamp on the plan; defaults to the default Harrier profile. */
  resolvedVehicle?: ResolvedVehicle;
  /** Caller-owned, per-run completion-only provider failure collector. */
  failureCollector?: ProviderFailureCollector;
}

interface Candidate {
  candidate: CorridorCandidate;
  summary: Ccs2Summary;
  view: StationLiveView;
  selectedCharger?: PlanSelectedCharger;
}

export type { Candidate as PlannerCandidate };
export interface PlanBundle {
  plan: TripPlan;
  /** Rich usable candidates from this run (views incl. plug health). */
  usableCandidates: Candidate[];
  route: { distanceKm: number; durationMin: number; geometry: import('./geo.js').Coords[] };
  /** Every road route this run considered, in the order tried. */
  routeAttempts?: RouteAttempt[];
}

/** Station evidence reused across route attempts inside ONE run. */
interface StoredStationDetail {
  summary: Ccs2Summary;
  view: StationLiveView;
  selectedCharger?: PlanSelectedCharger;
  /** Station-specific notes, re-emitted wherever this evidence is reused. */
  warnings: string[];
}

/** Run-wide state shared by every route attempt in this run. */
interface SharedRunState {
  /**
   * Live detail lookups already paid for in this run, keyed by station id.
   * A second route reuses them instead of spending the run's attempt budget
   * on the same stations again. Nothing here outlives the run.
   */
  detailStore: Map<number, StoredStationDetail>;
  routeAttempts: RouteAttempt[];
}

interface Cursor {
  chainageKm: number;
  /** detour to rejoin the route from this point (0 for the origin). */
  detourKm: number;
  socPct: number;
  /** true when the cursor cannot charge (trip origin). */
  isOrigin: boolean;
  /** The charger this cursor stands at; absent at the origin. */
  stationId?: number;
}

/**
 * Real road distances this run has already measured, by leg. Selection starts
 * from the map estimate; once a leg has been driven by the router, its real
 * length replaces the estimate, so a stop that was only just reachable on
 * paper is not picked twice.
 */
type MeasuredLegs = Map<string, number>;
const legKey = (from: number | undefined, to: number | null): string => `${from ?? 'origin'}>${to ?? 'destination'}`;
/** Passes over the stop choice before the run gives up on measured roads. */
const MAX_ROAD_PASSES = 12;

interface ChosenStop {
  cand: Candidate;
  legKm: number;
  routedLeg?: CertifiedRouteLeg;
  arriveSocPct: number;
}

export type { ChosenStop };

/** Fine-grained cause carried on not_determined outcomes (audit + UI). */
export type NotDeterminedCause =
  | 'throttled' // run-level first 429 (client budget stop)
  | 'auth' // 401/403: upstream rejected credentials
  | 'budget-exhausted' // hard attempt cap reached before full coverage
  | 'deadline' // time budget reached; run cancelled
  | 'sample-throttled' // a corridor sample saw a 429 (fail-closed scan)
  | 'scan-coverage' // too many failed samples: coverage incomplete
  | 'candidate-holes' // per-station lookups failed: impossibility claims unsafe
  | 'route-leg' // final selected sequence failed actual road certification
  | 'network' // a provider (routing or chargers) was unreachable mid-run
  | 'ai-provider'; // the AI provider refused or failed the request (AI runs only)

export class PlanningError extends Error {
  /**
   * Additive terminal coverage evidence. Set in ONE place by the
   * planTripDetailed catch for not_determined outcomes; never a verdict.
   */
  coverage?: RunCoverageSnapshot;
  /** Machine-readable outcome for UI/MCP: not_determined is never a plan. */
  constructor(
    message: string,
    readonly code:
      | 'not_determined'
      | 'no_route'
      | 'infeasible' = 'infeasible',
    /** Optional fine-grained cause (used for not_determined audit outcomes). */
    readonly cause?: NotDeterminedCause,
  ) {
    super(message);
    this.name = 'PlanningError';
  }
}

const BRAND_ORDER: Record<StationLiveView['brand'], number> = {
  statiq: 0,
  tata: 1,
  bpcl: 2,
  hp: 3,
  other: 4,
};

/** Stop-to-stop leg: rejoin the route, drive the chainage, exit to next stop. */
function legKmBetween(prev: Cursor, chainageKm: number, detourKm: number,
  measured?: MeasuredLegs, stationId: number | null = null): number {
  return measured?.get(legKey(prev.stationId, stationId)) ??
    chainageKm - prev.chainageKm + prev.detourKm + detourKm;
}

export const DEFAULT_RUN_BUDGET: PlanRunBudget = {
  deadlineMs: 5 * 60_000,
  maxUpstreamCalls: 800,
};

/** Validate and snapshot via places before any provider or routing work. */
function copiedVia(via: readonly PlaceRef[]): PlaceRef[] {
  if (!Array.isArray(via) || via.length > 5 || Object.keys(via).length !== via.length)
    throw new RouterError('InvalidWaypoints', 'via must be a dense array of at most 5 places');
  return via.map(place => {
    if (!place || typeof place.label !== 'string' || !place.label.trim() ||
        !Number.isFinite(place.lat) || !Number.isFinite(place.lon) ||
        Math.abs(place.lat) > 90 || Math.abs(place.lon) > 180)
      throw new RouterError('InvalidWaypoints', 'via needs a label and valid coordinates');
    return { label: place.label, lat: place.lat, lon: place.lon };
  });
}

/**
 * Merge options over defaults WITHOUT letting explicit undefined fields
 * erase a default (a classic spread bug that produced NaN-free 0-stop plans).
 */
export function resolvePlanOptions(options: PlanOptions): ResolvedPlanOptions {
  const clean: PlanOptions = {};
  for (const [k, v] of Object.entries(options)) {
    if (v !== undefined) {
      (clean as Record<string, unknown>)[k] = v;
    }
  }
  clean.via = copiedVia(clean.via === undefined ? [] : clean.via);
  if (clean.maxChargerKw !== undefined &&
      (typeof clean.maxChargerKw !== 'number' || !Number.isFinite(clean.maxChargerKw) || clean.maxChargerKw <= 0)) {
    throw new RouterError('InvalidWaypoints', 'maxChargerKw must be a finite positive number');
  }
  const merged: ResolvedPlanOptions = { ...DEFAULT_PLAN_OPTIONS, ...clean };
  if (clean.reservePct !== undefined) {
    if (!Number.isFinite(clean.reservePct) || clean.reservePct < 0 || clean.reservePct > 49) {
      throw new RouterError('InvalidWaypoints', 'reservePct must be a finite number in 0..49');
    }
    merged.minArrivalSocPct = clean.reservePct;
  }
  if (clean.targetSoc !== undefined) {
    const reserve = clean.reservePct ?? 0;
    if (!Number.isFinite(clean.targetSoc) || clean.targetSoc < 15 || clean.targetSoc > 100 ||
        clean.targetSoc < reserve + 5) {
      throw new RouterError('InvalidWaypoints', 'targetSoc must be 15..100 and at least reservePct + 5');
    }
    merged.absoluteMaxSocPct = clean.targetSoc;
  }
  if (clean.routeAlternatives !== undefined) {
    if (!Number.isSafeInteger(clean.routeAlternatives) || clean.routeAlternatives < 1 ||
        clean.routeAlternatives > 3) {
      throw new RouterError('InvalidWaypoints', 'routeAlternatives must be an integer in 1..3');
    }
  }
  return merged;
}
/**
 * Upstream calls a retry on this route still needs before its corridor scan
 * can even finish. Returns null when the run can afford it, or an honest
 * shortfall sentence when it cannot (so the verdicts already reached are
 * reported instead of being lost to a doomed retry).
 */
function routeAttemptShortfall(route: RouteResult, budget: UpstreamBudget): string | null {
  const samples = Math.ceil(Math.max(0, route.distanceKm) / CORRIDOR_STEP_KM) + 1;
  const needed = samples + 1;
  const remaining = Math.max(0, budget.maxAttempts - budget.attemptsMade);
  if (remaining >= needed) return null;
  return `not checked: the run had ${remaining} of ${budget.maxAttempts} upstream calls left, ` +
    `short of the ~${needed} a ${Math.round(route.distanceKm)} km corridor scan needs`;
}

/**
 * Routes to try, fastest first: OSRM's alternatives when the client offers
 * them (one routing request), otherwise the historical single route. A
 * duck-typed router double without `routeCandidates` keeps the old path.
 */
async function resolveRouteCandidates(
  deps: PlannerDeps,
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  opts: ResolvedPlanOptions,
  hooks: GuardHooks,
): Promise<RouteResult[]> {
  try {
    return await routeCandidatesFor(
      deps.router, origin, destination, opts.via, hooks.signal, opts.routeAlternatives,
    );
  } catch (err) {
    try { hooks.failureCollector.record({
      endpointClass: 'none', phase: 'route', code: 'route_failed',
    }); } catch { /* diagnostics never alter policy */ }
    throw err;
  }
}

function legFeasible(km: number, departSoc: number,
  opts: ResolvedPlanOptions, vehicle: VehicleConfig): boolean {
  return km <= opts.maxLegKm + 1e-6 &&
    socAfterDrivingUncapped(km, departSoc, vehicle) >= opts.minArrivalSocPct - 1e-6;
}
function effectiveDeparture(cursor: Cursor, opts: ResolvedPlanOptions): number {
  if (cursor.isOrigin) return opts.startSocPct;
  return opts.targetSoc !== undefined
    ? Math.max(cursor.socPct, opts.targetSoc) : opts.absoluteMaxSocPct;
}

export async function planTrip(
  deps: PlannerDeps,
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  options: PlanOptions = {},
): Promise<TripPlan> {
  return (await planTripDetailed(deps, origin, destination, options)).plan;
}

/**
 * Optional controls for a caller that owns the run's lifetime (e.g. a
 * process-local long job). Progress is advisory and never gates execution;
 * cancel is propagated as an abort into the shared planner signal.
 */
export interface PlanRunControls {
  onProgress?: (stats: RunProgressStats) => void;
  signal?: AbortSignal;
}

/**
 * Like planTrip, but also returns this run's rich candidate set and route,
 * so callers (e.g. the AI planner) can validate and rebuild alternatives
 * without re-fetching anything live.
 */
export async function planTripDetailed(
  deps: PlannerDeps,
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  options: PlanOptions = {},
  controls: PlanRunControls = {},
): Promise<PlanBundle> {
  const baseOpts = resolvePlanOptions(options);
  const failureCollector = deps.failureCollector ?? createProviderFailureCollector();
  const vehicle = deps.vehicle ?? HARIER_EV_75;
  const resolvedVehicle: ResolvedVehicle = deps.resolvedVehicle ?? resolveVehicle();
  // A user-supplied real-world range only TIGHTENS the configured maximum
  // leg ceiling (the default 300 km remains when none is supplied); it never
  // raises that ceiling and never replaces the SoC/reserve/energy feasibility
  // gates. This keeps short-range evidence from reporting the default 300 km
  // ceiling for a vehicle grounded to a shorter range.
  const userSafeRangeKm = resolvedVehicle.realWorldRangeKm;
  const opts: ResolvedPlanOptions =
    userSafeRangeKm != null && Number.isFinite(userSafeRangeKm)
      ? { ...baseOpts, maxLegKm: Math.min(baseOpts.maxLegKm, userSafeRangeKm) }
      : baseOpts;
  const vehicleMeta: PlanVehicleMeta = {
    label: resolvedVehicle.label,
    catalogId: resolvedVehicle.catalogId,
    batteryKwh: resolvedVehicle.batteryKwh,
    claimedRangeKm: resolvedVehicle.claimedRangeKm,
    realWorldRangeKm: resolvedVehicle.realWorldRangeKm,
  };

  // Bounded run: overall deadline + a HARD shared attempt budget.
  // The budget is enforced at the TRANSPORT level when the client supports
  // it (real StatiqClient: every attempt incl. retries counts, and the first
  // 429/401/403 stops the run); duck-typed statiq doubles fall back to
  // logical per-dispatch counting. Either way the planner converts run
  // stops into an honest not_determined with coverage evidence - never a
  // verdict on the route, never silent confidence.
  const runBudgetSpec = opts.runBudget ?? DEFAULT_RUN_BUDGET;
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(
    () => deadlineController.abort(),
    Math.max(50, runBudgetSpec.deadlineMs),
  );
  const onExternalAbort = () => deadlineController.abort();
  if (controls.signal?.aborted) onExternalAbort();
  else controls.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const runBudget = new UpstreamBudget(runBudgetSpec.maxUpstreamCalls);
  const stats: RunProgressStats = {
    samplesPlanned: 0,
    samplesCompleted: 0,
    samplesOk: 0,
    samplesFailed: 0,
    candidatesPlanned: 0,
    candidatesProcessed: 0,
    candidatesDetailed: 0,
    candidateInventoryComplete: false,
    scanMs: 0,
    detailsStartedAt: null,
  };

  let clientBudgeted = false;
  if (typeof deps.statiq.attachRunBudget === 'function') {
    deps.statiq.attachRunBudget(runBudget, failureCollector);
    clientBudgeted = true;
  }
  const hooks: GuardHooks = {
    // Logical fallback only for statiq doubles without budget enforcement.
    reserveCall: clientBudgeted ? undefined : () => {
      try { runBudget.reserveAttempt(); } catch (err) {
        try {
          failureCollector.record({
            endpointClass: 'none', phase: 'run',
            code: err instanceof UpstreamRunStoppedError && err.cause === 'budget-exhausted'
              ? 'budget_exhausted'
              : err instanceof UpstreamRunStoppedError && err.cause === 'auth'
                ? 'fatal_auth'
                : 'fatal_throttled',
          });
        } catch { /* diagnostics never alter policy */ }
        throw err;
      }
    },
    budget: runBudget,
    failureCollector,
    stats,
    onProgress: controls.onProgress,
    signal: deadlineController.signal,
  };

  try {
  // 1) Road routes to try, fastest first. Alternatives arrive from the same
  //    routing request, so the next route costs no extra routing call. A
  //    route is dropped only on a verdict about ITS OWN chargers; anything
  //    else (coverage holes, throttling, deadline) stops the run honestly
  //    instead of shopping for a friendlier route.
  const routes = await resolveRouteCandidates(deps, origin, destination, opts, hooks);
  const shared: SharedRunState = { detailStore: new Map(), routeAttempts: [] };
  let lastError: PlanningError | null = null;
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i] as RouteResult;
    const label = routeAttemptLabel(i, routes.length);
    try {
      const bundle = await planCore(
        deps, origin, destination, opts, vehicle, vehicleMeta, hooks, route, shared,
      );
      shared.routeAttempts.push({
        index: i + 1, label, distanceKm: route.distanceKm,
        durationMin: route.durationMin, outcome: 'used',
      });
      bundle.plan.routeCandidates = [...shared.routeAttempts];
      announceRouteChange(bundle.plan, shared.routeAttempts);
      bundle.routeAttempts = [...shared.routeAttempts];
      return bundle;
    } catch (err) {
      // An alternative route's work hitting the run's attempt cap keeps the
      // verdicts already reached instead of losing them to a cap error.
      if (i > 0 && err instanceof UpstreamRunStoppedError &&
          err.cause === 'budget-exhausted' && lastError) {
        shared.routeAttempts.push({
          index: i + 1, label, distanceKm: route.distanceKm, durationMin: route.durationMin,
          outcome: 'infeasible',
          reason: `not finished: the run hit its upstream attempt cap (${err.message})`,
        });
        break;
      }
      if (!(err instanceof PlanningError)) throw err;
      // Never a verdict on the road route: report it and stop.
      if (!ROUTE_VERDICT_CODES.has(err.code)) throw err;
      shared.routeAttempts.push({
        index: i + 1, label, distanceKm: route.distanceKm, durationMin: route.durationMin,
        outcome: err.code === 'no_route' ? 'no_route' : 'infeasible',
        reason: err.message,
      });
      lastError = err;
      const next = routes[i + 1];
      if (!next) break;
      const shortfall = routeAttemptShortfall(next, runBudget);
      if (shortfall !== null) {
        shared.routeAttempts.push({
          index: i + 2, label: routeAttemptLabel(i + 1, routes.length),
          distanceKm: next.distanceKm, durationMin: next.durationMin,
          outcome: 'infeasible', reason: shortfall,
        });
        break;
      }
    }
  }
  if (!lastError) throw new Error('No road route could be planned');
  // A single route keeps its historical error untouched; several attempts
  // report every route and why it was dropped.
  if (shared.routeAttempts.length > 1) {
    const aggregate = aggregateRouteFailureMessage(origin, destination, shared.routeAttempts);
    throw new PlanningError(aggregate.message, aggregate.code);
  }
  throw lastError;
  } catch (err) {
  // ONE attachment point: convert wrapper stops into honest not_determined
  // first, then stamp every not_determined outcome. Diagnostic work is
  // fenced so it can never change execution, code, cause or message.
  let outcome: unknown = err;
  if (!(err instanceof PlanningError)) {
    // Run-fatal upstream stops (first throttle/auth) and per-caller cap
    // refusals (budget-exhausted; never retroactively cancelling reserved
    // work) both unwind the run as an honest not_determined
    if (err instanceof UpstreamRunStoppedError || err instanceof StatiqRunFatalError) {
      outcome = notDeterminedFromStop(runBudget, stats);
    } else if (isAbortLike(err)) {
      outcome = notDeterminedDeadline(runBudget, stats);
    } else if (isTransportFailure(err)) {
      outcome = new PlanningError(
        `Plan not determined: ${err instanceof RouterError ? 'the routing service' : 'a provider'}` +
          ` was unreachable mid-run (${safeErrorText(err)}).${coverageEvidence(stats, runBudget)}` +
          ' Nothing here is verified and no trip was saved - this is not a verdict on the route. Retry shortly.',
        'not_determined',
        'network',
      );
    }
  }
  if (outcome instanceof PlanningError && outcome.code === 'not_determined' &&
      outcome.coverage === undefined) {
    try { outcome.coverage = snapshotCoverage(stats, runBudget); }
    catch { /* diagnostics never alter execution or verdicts */ }
  }
  throw outcome;
  } finally {
  // Cancellation cleanup: never let a generous deadline hold the run.
  clearTimeout(deadlineTimer);
  controls.signal?.removeEventListener('abort', onExternalAbort);
  // If the run is still in flight anywhere (exception paths), cancel it.
  deadlineController.abort();
  }
}

/**
 * Plain transport failures (DNS, reset, refused, OSRM HTTP 5xx) - never
 * input validation. They become an honest not_determined instead of an
 * opaque internal error.
 */
function isTransportFailure(err: unknown): boolean {
  if (err instanceof RouterError) {
    return err.code === 'Network' || /^HTTP 5\d\d$/.test(err.code);
  }
  if (!(err instanceof Error)) return false;
  if (err.name === 'TypeError' && /fetch failed|network|terminated|socket/i.test(err.message)) return true;
  return /ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UND_ERR/.test(
    `${err.message} ${(err as { cause?: { code?: string } }).cause?.code ?? ''}`);
}

/** Short, credential-free description of a transport error. */
function safeErrorText(err: unknown): string {
  if (err instanceof RouterError) return err.code === 'Network' ? 'network error' : err.code;
  const code = (err as { cause?: { code?: unknown } })?.cause?.code;
  return typeof code === 'string' && /^[A-Z_]{3,32}$/.test(code) ? code : 'network error';
}

/** Progress markers so a failed run can report honest coverage evidence. */
export interface RunProgressStats {
  /** Marker sample points the corridor planned (known plan-first). */
  samplesPlanned: number;
  /**
   * Samples COMPLETED before the stop: responses received (ok or failed).
   * In-flight/fatal-unwound samples are not completed. This is a completion
   * count, never a dispatch count - actual transport attempts are counted
   * separately by the run budget and reported as 'N of M upstream attempts'.
   */
  samplesCompleted: number;
  samplesOk: number;
  samplesFailed: number;
  /** Unique candidate pool planned for the details phase (both bands). */
  candidatesPlanned: number;
  /** Candidates whose per-station lookup COMPLETED (fetched, empty or skipped). */
  candidatesProcessed: number;
  /** Candidates successfully detailed into the selection pool. */
  candidatesDetailed: number;
  /**
   * True ONLY after scanCorridor resolved. Until then candidate inventory
   * is unknown, so a 0 count must never read as a complete empty pool.
   */
  candidateInventoryComplete: boolean;
  /** Corridor scan phase wall time, ms (set when the scan returns). */
  scanMs: number;
  /** Details-phase start (Date.now() epoch; null until the phase starts). */
  detailsStartedAt: number | null;
}

/** Human-readable aggregate for not_determined evidence (run level). */
function coverageEvidence(stats: RunProgressStats, budget?: UpstreamBudget): string {
  const bits: string[] = [];
  if (stats.samplesCompleted > 0 || stats.samplesPlanned > 0) {
    // Mid-scan stops carry the partially-completed plan honestly: the
    // completed-so-far count plus the full planned denominator. Display is
    // OK/COMPLETED/PLANNED - a completion count, never a dispatch count
    // (actual attempts are the separate 'N of M upstream attempts' figure).
    const plannedSuffix =
      stats.samplesPlanned > stats.samplesCompleted ? ` of ${stats.samplesPlanned} planned` : '';
    bits.push(
      `route samples covered ${stats.samplesOk}/${stats.samplesCompleted}` +
        `${plannedSuffix}` +
        (stats.samplesFailed > 0 ? ` (${stats.samplesFailed} failed)` : ''),
    );
  }
  if (stats.candidatesPlanned > 0) {
    const remaining = Math.max(0, stats.candidatesPlanned - stats.candidatesProcessed);
    bits.push(
      `candidates processed ${stats.candidatesProcessed}/${stats.candidatesPlanned}` +
        ` (${stats.candidatesDetailed} detailed, ${remaining} remaining)`,
    );
  }
  if (budget && budget.reservedButUnknown > 0) {
    const held = budget.reservedButUnknown;
    // Unknown bulk transport state is NOT an observed dispatch. Surface the
    // worst-case hold distinctly so no reservation is presented as completed.
    bits.push(
      `${held} upstream attempt reservation${held === 1 ? '' : 's'} held unconfirmed` +
        ' (fail-closed; not counted as observed dispatches)',
    );
  }
  // DERIVED WORK ESTIMATE (ADVISORY REPORTING ONLY - never gates
  // execution; the owner policy is every-candidate-checked, and runs
  // proceed until the budget/deadline is hit). Sustained-pacing product,
  // explicitly NOT a strict finite-run bound: first-dispatch and
  // rolling-window credits shift the true time either way.
  const est = estimateRunWork(stats);
  if (est.remainingCalls > 0) {
    const scanIncomplete = stats.samplesPlanned > stats.samplesCompleted;
    bits.push(
      `rough estimate: ~${est.remainingCalls} more upstream calls remain for full fresh coverage` +
        ` (~${(est.remainingEstimateMs / 60_000).toFixed(1)} min at` +
        ` ~${(est.pacePerCallMs / 1000).toFixed(2)}s/call sustained safety pacing - advisory,` +
        ' a sustained-pacing estimate, not a strict bound; zero-retry assumption - latency, backoff and retries only add' +
        (scanIncomplete ? '; the candidate pool is not yet discovered' : '') +
        ')',
    );
  }
  const timings: string[] = [];
  if (stats.scanMs > 0) timings.push(`scan phase ~${Math.round(stats.scanMs)}ms`);
  if (stats.detailsStartedAt != null) {
    timings.push(`details phase ~${Math.max(0, Math.round(Date.now() - stats.detailsStartedAt))}ms so far`);
  }
  if (timings.length > 0) bits.push(timings.join(', '));
  return bits.length > 0 ? ` ${bits.join('; ')}.` : '';
}

/** Build ONE terminal coverage snapshot from live counters (diagnostic only). */
function snapshotCoverage(stats: RunProgressStats, budget: UpstreamBudget): RunCoverageSnapshot {
  const est = estimateRunWork(stats);
  return {
    samplesPlanned: stats.samplesPlanned,
    samplesCompleted: stats.samplesCompleted,
    samplesOk: stats.samplesOk,
    samplesFailed: stats.samplesFailed,
    candidatesPlanned: stats.candidatesPlanned,
    candidatesProcessed: stats.candidatesProcessed,
    candidatesDetailed: stats.candidatesDetailed,
    candidateInventoryComplete: stats.candidateInventoryComplete,
    observedAttempts: budget.completedAttempts,
    maxAttempts: budget.maxAttempts,
    unconfirmedReservations: budget.reservedButUnknown,
    remainingCalls: est.remainingCalls,
    remainingEstimateMs: est.remainingEstimateMs,
    pacePerCallMs: est.pacePerCallMs,
  };
}

/**
 * Map an upstream stop to an honest not_determined. Fatal stops
 * (throttle/auth) are read from the budget; a null fatal cause means the
 * unwinding error was a per-caller cap refusal (budget-exhausted -
 * reserved work was never cancelled, the run simply found no room).
 */
function notDeterminedFromStop(budget: UpstreamBudget, stats: RunProgressStats): PlanningError {
  const coverage = coverageEvidence(stats, budget);
  const held = budget.reservedButUnknown;
  const attempts = `after ${budget.completedAttempts} of ${budget.maxAttempts} observed upstream attempts` +
    (held > 0 ? ` (${held} unconfirmed reservation${held === 1 ? '' : 's'} held, not counted as dispatched)` : '');
  if (budget.stopped === 'throttled') {
    const wait =
      budget.retryAfterMs != null
        ? ` The API asked to wait ${Math.ceil(budget.retryAfterMs / 1000)}s before any future request.`
        : '';
    return new PlanningError(
      `Plan not determined: the charger API throttled this run (429) ${attempts}.${coverage}` +
        ' No plan was produced, nothing is verified and no trip was saved - this is not a verdict on the route.' +
        wait,
      'not_determined',
      'throttled',
    );
  }
  if (budget.stopped === 'auth') {
    return new PlanningError(
      `Plan not determined: the charger API rejected this run's credentials (401/403) ${attempts}.${coverage}` +
        " No plan was produced and no trip was saved. Check the server's charger-API credentials.",
      'not_determined',
      'auth',
    );
  }
  // budget-exhausted: coverage is undetermined - never a route-impossibility
  // claim, never silent confidence.
  return new PlanningError(
    `Plan not determined: the run exhausted its budget of ${budget.maxAttempts} upstream attempts` +
      ` before the whole route could be scanned.${coverage}` +
      ' Coverage is incomplete - this is NOT a verdict that the route is impossible, and no trip was saved.' +
      ' Retry, or raise the run budget for long routes.',
    'not_determined',
    'budget-exhausted',
  );
}

/** Deadline expiry (cancellation) is also an honest not_determined. */
function notDeterminedDeadline(budget: UpstreamBudget, stats: RunProgressStats): PlanningError {
  return new PlanningError(
    `Plan not determined: the run exceeded its time budget (${budget.completedAttempts}` +
      ` of ${budget.maxAttempts} observed upstream attempts used` +
      (budget.reservedButUnknown > 0
        ? `; ${budget.reservedButUnknown} unconfirmed reservation(s) held` : '') +
      ') and was cancelled before the route could be verified.' +
      `${coverageEvidence(stats, budget)} No plan was produced and no trip was saved; nothing here is verified.`,
    'not_determined',
    'deadline',
  );
}

/** Inner planning core: everything that runs inside the bounded budget. */
interface GuardHooks {
  /** Logical-dispatch reserve (fallback; real clients enforce per attempt). */
  reserveCall?: () => void;
  /** The shared run budget (coverage evidence on failure). */
  budget: UpstreamBudget;
  /** Progress stats updated by planCore for honest failure evidence. */
  stats: RunProgressStats;
  /** Advisory progress sink; its failure never alters planning. */
  onProgress?: (stats: RunProgressStats) => void;
  signal: AbortSignal;
  failureCollector: ProviderFailureCollector;
}

async function planCore(
  deps: PlannerDeps,
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  opts: ResolvedPlanOptions,
  vehicle: VehicleConfig,
  vehicleMeta: PlanVehicleMeta,
  hooks: GuardHooks,
  /** The road route for THIS attempt (fastest first, then alternatives). */
  route: RouteResult,
  /** Run-wide evidence shared by every attempt in this run. */
  shared: SharedRunState,
): Promise<PlanBundle> {
  const processedBaseline = hooks.stats.candidatesProcessed;
  const reportProgress = (): void => {
    if (!hooks.onProgress) return;
    try { hooks.onProgress({ ...hooks.stats }); } catch { /* advisory only */ }
  };
  /** Wrapper threads the deadline; budget enforcement lives in the client
   *  for real statiq deps (per transport attempt) or in reserveCall for
   *  duck-typed doubles (per logical dispatch). */
  // Capability is explicit/grounded, not method presence alone: the real
  // client reports whether THIS transport serves bulk endpoints. Doubles
  // without the capability method but with bulk methods opt in explicitly.
  const bulkCapable = (): boolean => deps.statiq.bulkSupported?.() !== false;
  const bulkScan = typeof deps.statiq.markersBulk === 'function' && bulkCapable();
  const bulkDetails = typeof deps.statiq.detailsBulk === 'function' && bulkCapable();
  const guardedStatiq = {
    markers: (
      lat: number,
      lon: number,
      _signal?: AbortSignal,
      context?: ProviderCallContext,
    ) => {
      hooks.reserveCall?.();
      return deps.statiq.markers(lat, lon, hooks.signal, context);
    },
    detailsWithMeta: (
      stationId: number,
      onDispatch?: (dispatchSeq: number) => void,
    ) => {
      hooks.reserveCall?.();
      return deps.statiq.detailsWithMeta(stationId, hooks.signal, {
        endpointClass: 'stations/details', phase: 'details', sampleOrdinal: null,
        onDispatch,
      });
    },
    ...(bulkScan ? {
      // Forward ALL four args: corridor's fourth onItem callback carries
      // incremental scan progress/ordinals. Dropping it made the real plan
      // path ingest zero markers even though direct-source tests passed.
      markersBulk: (
        points: readonly { lat: number; lon: number }[],
        _signal?: AbortSignal,
        context?: ProviderCallContext,
        onItem?: (
          result: import('./statiq.js').BulkItemResult<import('./types.js').StatiqMarkersResponse>,
          index: number,
        ) => void,
      ) => deps.statiq.markersBulk(points, hooks.signal, context ?? {
        endpointClass: 'stations/markers' as const,
        phase: 'scan' as const,
      }, onItem),
    } : {}),
  };

  // 1) The road route for THIS attempt. The caller fetched the fastest route
  //    and its alternatives once; a route that cannot be charged is dropped
  //    there and the next one is planned here instead.
  const cum = cumulativeKm(route.geometry);
  const totalKm = cum[cum.length - 1] as number;

  // 2) Live corridor scan for candidate stations.
  const scanStartedAt = Date.now();
  const corridor = await scanCorridor(guardedStatiq, route.geometry, {
    maxOffRouteKm: opts.fallbackDetourKm,
    signal: hooks.signal,
    failureCollector: hooks.failureCollector,
    // INCREMENTAL SCAN PROGRESS: counters flow in per completed sample,
    // so a fatal stop MID-SCAN (first 429/auth, cap exhaustion, deadline)
    // still reports the actual samples completed/ok/failed in the
    // not_determined evidence (the plan arrives before any dispatch).
    // ADVISORY ONLY: progress reporting never gates execution - the owner
    // policy is every-candidate-checked, and the run proceeds until the
    // budget/deadline is hit (the derived estimate appears in the failure
    // evidence as rough reporting, nothing more).
    onProgress: (p) => {
      hooks.stats.samplesPlanned = p.planned;
      hooks.stats.samplesCompleted = p.completed;
      hooks.stats.samplesOk = p.ok;
      hooks.stats.samplesFailed = p.failed;
      reportProgress();
    },
  });
  // Inventory is knowable only once the scan CALL resolves. Until this
  // line, candidatesPlanned=0 means UNKNOWN, never "no candidates found".
  hooks.stats.candidateInventoryComplete = true;
  const warnings: string[] = [...corridor.warnings];
  // Phase accounting (a completed scan reconciles to the same values the
  // incremental callbacks already carried; the plan-first report arrives
  // before any dispatch).
  hooks.stats.scanMs = Date.now() - scanStartedAt;
  hooks.stats.samplesPlanned = corridor.samplesPlanned;
  hooks.stats.samplesCompleted = corridor.samples + corridor.failedSamples.length;
  hooks.stats.samplesOk = corridor.samples;
  hooks.stats.samplesFailed = corridor.failedSamples.length;
  hooks.stats.candidatesPlanned = corridor.candidates.length;
  reportProgress();

  // FAIL CLOSED: persistent throttling or a scan with too many holes can
  // never be presented as a verified plan.
  const throttled = corridor.failedSamples.filter((f) => f.cause === 'throttled').length;
  const failedFrac =
    corridor.samplesPlanned > 0 ? corridor.failedSamples.length / corridor.samplesPlanned : 0;
  if (throttled > 0) {
    throw new PlanningError(
      'Plan not determined: the charger API is throttling requests (429).' +
        `${coverageEvidence(hooks.stats)} Nothing here is verified` +
        ' - please retry in a minute. No trip was saved.',
      'not_determined',
      'sample-throttled',
    );
  }
  if (failedFrac > 0.05) {
    throw new PlanningError(
      `Plan not determined: ${corridor.failedSamples.length} of ${corridor.samplesPlanned} route samples ` +
        'could not be scanned. Charger coverage is incomplete; refusing to present this as a verified plan.',
      'not_determined',
      'scan-coverage',
    );
  }

  // 3) Live details + CCS2 DC classification for EVERY corridor candidate.
  //    OWNER DIRECTIVE: every unique candidate is checked, with no
  //    window/candidate pruning. Bulk-capable clients use ordered batches;
  //    legacy doubles use individual lookups with a few in flight so
  //    latency can overlap the pacing gap. Selection still prefers the
  //    primary band and never detours far for a brand, but it CONSULTS
  //    every fetched candidate.
  //
  //    CONCURRENCY EVIDENCE (offline harness, Linux; latency shaped like the
  //    replica): at 40ms latency / 200ms gaps, 12 calls took ~2244ms with 3
  //    workers and ~2242ms with 100 (max 1 request actually in flight); at
  //    600ms latency 3 workers overlapped (~2955ms). Multiple checks in
  //    flight therefore help only when latency exceeds the gap - they never
  //    reduce the request count and never remove pacing: the limiter alone
  //    decides pace (25/60s + 2s are conservative PROJECT SAFETY DEFAULTS,
  //    not a provider contract).
  const detailCache = new Map<number, Candidate>();
  /**
   * Station evidence this RUN already paid for (an earlier road route in the
   * same run), keyed by station id. Reusing it costs no upstream call and no
   * freshness: it was fetched live minutes ago in this same run, and nothing
   * is persisted. The route-specific chainage/off-route geometry always comes
   * from the CURRENT corridor, never from the stored attempt.
   */
  const reuseStoredDetail = (c: CorridorCandidate): boolean => {
    const stored = shared.detailStore.get(c.stationId);
    if (!stored) return false;
    detailCache.set(c.stationId, {
      candidate: c,
      summary: stored.summary,
      view: stored.view,
      ...(stored.selectedCharger ? { selectedCharger: stored.selectedCharger } : {}),
    });
    warnings.push(...stored.warnings);
    return true;
  };
  /** Candidates whose per-station lookup completed WITHOUT data (fetch
   *  error or a 200 with a null station): UNKNOWN - unlike known-unusable
   *  stations (all-faulted plugs), an unknown candidate could have been
   *  usable, so impossibility claims must respect it (see selection). */
  const unknownCandidates = new Set<number>();
  /** All response-side validation for one candidate, shared by the legacy
   *  per-station lookup and the ordered bulk-details path. */
  const ingestDetail = (
    c: CorridorCandidate,
    response: import('./types.js').StatiqDetailsResponse,
    fetchedAt: Date,
    recordDetail: (code: ProviderFailureCode) => void,
  ): void => {
    // Station-specific notes are collected first so they can be stored with
    // the evidence and re-emitted wherever this run reuses it.
    const notes: string[] = [];
    // A details payload must describe the station actually requested.
    // Otherwise another station's plugs could inherit this candidate's
    // chainage and reachability. Treat that lookup as unknown, not usable.
    if (!hasFreshProvenance(response)) {
      recordDetail('nonfresh_provenance');
      throw new Error('Station details response does not match the request');
    }
    if (!response || response.ok !== true) {
      recordDetail('ok_false_response');
      throw new Error('Station details response does not match the request');
    }
    if (response.station && response.station.stationId !== c.stationId) {
      recordDetail('station_id_mismatch');
      throw new Error('Station details response does not match the request');
    }
    // Absent charger/connector lists are missing evidence, not proof
    // there are no usable plugs. Explicit empty lists remain valid.
    if (response.station && (!Array.isArray(response.station.chargers) ||
        response.station.chargers.some((charger) => !charger || !Array.isArray(charger.connectors)))) {
      recordDetail('invalid_details_shape');
      throw new Error('Station details are missing charger or connector lists');
    }
    if (response.station) {
      const summary = summarizeCcs2(response.station);
      if (summary.hasInvalidUsableAvailability) {
        recordDetail('invalid_connector_availability');
        if (!summary.isUsable) throw new Error('Usable connector availability is malformed');
        notes.push(`Station "${c.name}" (${c.stationId}) has invalid connector availability; only independently usable plugs support this plan.`);
      }
      if (summary.hasInvalidUsablePower) recordDetail('invalid_charger_power');
      if (summary.isUsable && summary.hasInvalidUsablePower && summary.maxKw == null) {
        // Connector health is known, but there is no supported power for
        // timing this candidate. Preserve a hole, not a known-unusable
        // verdict and not the legacy missing-only 50 kW estimate.
        throw new Error('Usable charger power is malformed');
      }
      if (summary.isUsable && summary.maxKw != null && (summary.hasInvalidUsablePower || summary.hasMissingUsablePower)) {
        notes.push(`Station "${c.name}" (${c.stationId}) has incomplete charger power data; planning uses a charger with known power only.`);
      }
      if (summary.hasInvalidSelectedTariff) recordDetail('invalid_tariff');
      if (summary.hasInvalidSelectedTariff) {
        notes.push(`Station "${c.name}" (${c.stationId}) has an invalid tariff; its charging cost is unknown.`);
      }
      const concreteMax = opts.maxChargerKw;
      const certification = Number.isFinite(concreteMax) && concreteMax > 0
        ? certifyCappedCharger(response.station, concreteMax)
        : null;
      if (certification?.status === 'incomplete') {
        throw new Error('Usable CCS2 charger power is incomplete, so cap compliance is unknown');
      }
      if (certification?.status === 'policy-ineligible') {
        notes.push(`Skipping "${c.name}" (${c.stationId}): no usable charger is rated at or below the configured kW cap.`);
      }
      const capSelected = certification?.status === 'selected' ? certification.selected : null;
      if (certification?.status !== 'policy-ineligible') {
        const view = toStationView(response.station, fetchedAt);
        const selectedCharger = capSelected
          ? { ...capSelected, lastUsedOn: response.station.chargers.find(ch => ch.chargerId === capSelected.chargerId)?.lastUsedOn ?? null }
          : undefined;
        detailCache.set(c.stationId, {
          candidate: c,
          summary,
          view,
          ...(selectedCharger ? { selectedCharger } : {}),
        });
        shared.detailStore.set(c.stationId, {
          summary,
          view,
          ...(selectedCharger ? { selectedCharger } : {}),
          warnings: [...notes],
        });
        warnings.push(...notes);
        hooks.stats.candidatesDetailed = detailCache.size;
        reportProgress();
      } else {
        warnings.push(...notes);
      }
    } else {
      // 200 with a null station: data inconsistency - an unknown, not a
      // verdict; leave a visible hole instead of passing silently
      recordDetail('null_station');
      unknownCandidates.add(c.stationId);
      warnings.push(...notes);
      warnings.push(`Skipping "${c.name}" (${c.stationId}): the station returned no data.`);
    }
  };

  const recordDetailFor = (seq: { value: number | null }): ((code: ProviderFailureCode) => void) =>
    (code: ProviderFailureCode): void => {
      try { hooks.failureCollector.record({
        endpointClass: 'stations/details', phase: 'details',
        dispatchSeq: seq.value, httpStatus: 200, code,
      }); } catch { /* diagnostics never alter planning */ }
    };

  const markUnknown = (c: CorridorCandidate, err: unknown): void => {
    unknownCandidates.add(c.stationId);
    warnings.push(err instanceof Error && /cap compliance is unknown/.test(err.message)
      ? `Skipping "${c.name}" (${c.stationId}): charger power is incomplete, so cap compliance is unknown.`
      : err instanceof Error && err.message === 'Usable connector availability is malformed'
      ? `Skipping "${c.name}" (${c.stationId}): connector availability is invalid; usable charger evidence is unknown.`
      : err instanceof Error && err.message === 'Usable charger power is malformed'
      ? `Skipping "${c.name}" (${c.stationId}): usable charger power is invalid; charging time cannot be verified.`
      : `Skipping "${c.name}" (${c.stationId}): live details unavailable.`);
  };

  const isRunFatal = (err: unknown): boolean =>
    isAbortLike(err) || err instanceof UpstreamRunStoppedError || err instanceof StatiqRunFatalError;

  const fetchCandidate = async (c: CorridorCandidate): Promise<void> => {
    if (detailCache.has(c.stationId)) return;
    if (reuseStoredDetail(c)) return;
    const seq: { value: number | null } = { value: null };
    const recordDetail = recordDetailFor(seq);
    try {
      const { response, fetchedAt } = await guardedStatiq.detailsWithMeta(
        c.stationId,
        (dispatchSeq) => { seq.value = dispatchSeq; },
      );
      ingestDetail(c, response, fetchedAt, recordDetail);
    } catch (err) {
      // run-fatal stops (budget gate, first throttle/auth) and deadline
      // aborts unwind the run; they are not per-candidate skips
      if (isRunFatal(err)) throw err;
      markUnknown(c, err);
    }
    // processed counts every COMPLETED per-station lookup (fetched, empty
    // or skipped) - run-fatal unwinds do not reach this line.
    hooks.stats.candidatesProcessed += 1;
    reportProgress();
  };

  /** Ordered bulk-details path. Every unique candidate gets exactly one
   *  lookup, ingested incrementally as each batch resolves. A later fatal /
   *  unknown transport therefore CANNOT erase earlier verified detail work:
   *  processed/detailed counters stay truthful for the retained progress. */
  const fetchBulkFor = async (pool: readonly CorridorCandidate[]): Promise<void> => {
    if (pool.length === 0) return;
    // A station whose live detail this run already holds needs no second
    // lookup: that would spend the run's attempt budget twice for one fact.
    const pending = pool.filter((c) => !detailCache.has(c.stationId));
    if (pending.length === 0) return;
    const processed = new Set<number>();
    const ingestBulkItem = (
      item: import('./statiq.js').BulkItemResult<import('./statiq.js').StationDetailsWithMeta> | undefined,
      index: number,
    ): void => {
      if (processed.has(index)) return;
      const c = pending[index];
      if (!c) return;
      processed.add(index);
      const seq: { value: number | null } = { value: null };
      const recordDetail = recordDetailFor(seq);
      try {
        if (!item) throw new Error('Bulk detail result missing');
        if (item.outcome !== 'ok' || !item.response) {
          recordDetail('unknown');
          throw new Error('Bulk detail lookup unavailable');
        }
        ingestDetail(c, item.response.response, item.response.fetchedAt, recordDetail);
      } catch (err) {
        if (isRunFatal(err)) throw err;
        markUnknown(c, err);
      }
      // processed counts every COMPLETED lookup (fetched, empty or unknown
      // hole); only a successful ingest reaches candidatesDetailed/detailed.
      hooks.stats.candidatesProcessed += 1;
      reportProgress();
    };

    let returned: readonly import('./statiq.js').BulkItemResult<import('./statiq.js').StationDetailsWithMeta>[] = [];
    try {
      returned = await deps.statiq.detailsBulk(
        pending.map((c) => c.stationId), hooks.signal,
        { endpointClass: 'stations/details', phase: 'details' }, ingestBulkItem);
    } catch (err) {
      // Retain every callback-ingested item; remaining candidates are NOT
      // counted as processed (they never completed) and the fatal stop runs
      // a truthful not_determined with the partial coverage evidence.
      for (let i = 0; i < returned.length; i++) ingestBulkItem(returned[i], i);
      throw err;
    }
    // Dual coverage: doubles without a callback still return a complete list.
    // The Set prevents any double-ingest for clients that did call back.
    for (let i = 0; i < returned.length; i++) ingestBulkItem(returned[i], i);
    for (let i = 0; i < pending.length; i++) {
      if (!processed.has(i)) ingestBulkItem(undefined, i);
    }
  };
  const fetchAllBulk = (): Promise<void> => fetchBulkFor(corridor.candidates);

  // Reuse this run's earlier-route evidence BEFORE any new lookup, so a
  // second road route only pays for stations it has not already seen.
  for (const c of corridor.candidates) reuseStoredDetail(c);

  /** Lookup bookkeeping for SMART search: a candidate is requested once. */
  const requested = new Set<number>(detailCache.keys());
  const fetchSome = async (pool: readonly CorridorCandidate[]): Promise<void> => {
    const todo = pool.filter((c) => !requested.has(c.stationId));
    if (todo.length === 0) return;
    for (const c of todo) requested.add(c.stationId);
    if (bulkDetails) await fetchBulkFor(todo);
    else await pMap(todo, CANDIDATE_FETCH_CONCURRENCY, fetchCandidate);
  };
  const SMART_BATCH = 4;
  const SMART_CLUSTER_EXTRA = 4;
  /**
   * SMART next-stop search. Candidate geometry alone decides which hops are
   * physically reachable (chainage, detour and SoC; no details needed), so
   * only those are looked up - primary detour band first, farthest first,
   * in small batches - and the search stops at the first usable one plus a
   * small brand-cluster check. The final choice is still made by the same
   * chooseNextStop rules over FRESHLY checked stations only; unchecked
   * stations are never used. Returning null means every reachable
   * candidate in the window was looked up and none was usable.
   */
  const chooseNextSmart = async (cursor: Cursor, opts: ResolvedPlanOptions,
    measured: MeasuredLegs, warnings: string[]): Promise<ChosenStop | null> => {
    const depart = effectiveDeparture(cursor, opts);
    const reach = corridor.candidates
      .map((c) => ({ c, legKm: legKmBetween(cursor, c.chainageKm, c.offRouteKm, measured, c.stationId) }))
      .filter(({ c, legKm }) => c.chainageKm > cursor.chainageKm + 1 && legKm > 1 &&
        legFeasible(legKm, depart, opts, vehicle))
      .sort((a, b) => b.legKm - a.legKm || a.c.stationId - b.c.stationId);
    const isUsable = (id: number): boolean => detailCache.get(id)?.summary.isUsable === true;
    const tiers = [
      reach.filter((x) => x.c.offRouteKm <= opts.primaryDetourKm),
      reach.filter((x) => x.c.offRouteKm > opts.primaryDetourKm),
    ];
    for (const tier of tiers) {
      for (;;) {
        let found: { c: CorridorCandidate; legKm: number } | null = null;
        const batch: CorridorCandidate[] = [];
        for (const x of tier) {
          if (!requested.has(x.c.stationId)) {
            batch.push(x.c);
            if (batch.length >= SMART_BATCH) break;
            continue;
          }
          if (batch.length === 0 && isUsable(x.c.stationId)) { found = x; break; }
        }
        if (found) {
          // Brand tie-break parity: look at a few unchecked neighbours inside
          // the same chainage cluster before the final rule-based choice.
          const anchor = found;
          await fetchSome(tier
            .filter((x) => !requested.has(x.c.stationId) && anchor.legKm - x.legKm <= opts.brandClusterKm)
            .slice(0, SMART_CLUSTER_EXTRA)
            .map((x) => x.c));
          const usableNow = [...detailCache.values()].filter((r) => r.summary.isUsable);
          return chooseNextStop(usableNow, cursor, opts, vehicle, warnings, measured);
        }
        if (batch.length === 0) break;
        await fetchSome(batch);
      }
    }
    return null;
  };

  // The WHOLE unique pool, both detour bands. Bulk-capable clients use one
  // ordered batch transport; legacy doubles keep individual per-station
  // lookups through pMap(4). Either way every candidate is checked, with no
  // pruning by brand, power or rank and the same route geometry.
  const CANDIDATE_FETCH_CONCURRENCY = 4;
  const smart = opts.searchMode === 'smart';
  hooks.stats.detailsStartedAt = Date.now();
  reportProgress();
  if (smart) {
    // Lookups happen lazily inside the selection loop below.
  } else if (bulkDetails) {
    await fetchAllBulk();
  } else {
    await pMap(corridor.candidates, CANDIDATE_FETCH_CONCURRENCY, fetchCandidate);
  }
  const usable: Candidate[] = [...detailCache.values()]
    .filter((r) => r.summary.isUsable)
    .sort((a, b) => a.candidate.chainageKm - b.candidate.chainageKm);

  // 4) Greedy stop selection with minimal-charge lookahead.
  const destLegKm = Math.max(0, totalKm);
  if (!smart && usable.length === 0 && !legFeasible(destLegKm, opts.startSocPct, opts, vehicle)) {
    // IMPOSSIBILITY CLAIMS NEED COMPLETE KNOWLEDGE: any UNKNOWN candidate
    // (lookup failed / empty response) could have been the usable one, so
    // 'no usable station' cannot be certified over holes.
    if (unknownCandidates.size > 0) {
      throw new PlanningError(
        `Plan not determined: ${unknownCandidates.size} candidate charger lookups lacked usable detail evidence,` +
          ` so "no usable station on this route" cannot be certified over incomplete coverage.` +
          ' This is not a route verdict; no trip was saved. Retry.',
        'not_determined',
        'candidate-holes',
      );
    }
    throw new PlanningError(
      Number.isFinite(opts.maxChargerKw)
        ? `No usable CCS2 DC charging station is certified at or below the active ${opts.maxChargerKw} kW cap.`
        : 'No usable CCS2 DC charging stations were found along this route within the detour limit.',
      'no_route',
    );
  }

  /** One pass of the stop choice, over estimates and every road measured so far. */
  const selectStops = async (opts: ResolvedPlanOptions, measured: MeasuredLegs,
    passWarnings: string[]): Promise<ChosenStop[]> => {
    let cursor: Cursor = {
      chainageKm: 0,
      detourKm: 0,
      socPct: opts.startSocPct,
      isOrigin: true,
    };
    const chosen: ChosenStop[] = [];
    let guard = 0;
    while (!legFeasible(
      measured.get(legKey(cursor.stationId, null)) ??
        Math.max(0, totalKm - cursor.chainageKm + cursor.detourKm),
      effectiveDeparture(cursor, opts),
      opts, vehicle,
    )) {
      if (++guard > 60) {
        throw new PlanningError(
          'Planner exceeded its stop budget; is the route chargeable at all?',
          'infeasible',
        );
      }
      let next = smart
        ? await chooseNextSmart(cursor, opts, measured, passWarnings)
        : chooseNextStop(usable, cursor, opts, vehicle, passWarnings, measured);
      if (!next) {
        // IMPOSSIBILITY CLAIMS NEED COMPLETE KNOWLEDGE of the window being
        // claimed: an UNKNOWN candidate inside (cursor, cursor+maxLeg] could
        // have covered this gap, so 'no charger within N km' cannot be
        // certified over a hole in exactly that window.
        const unknownInWindow = corridor.candidates.filter(
          (c) =>
            unknownCandidates.has(c.stationId) &&
            c.chainageKm > cursor.chainageKm + 1 &&
            c.chainageKm <= cursor.chainageKm + opts.maxLegKm,
        );
        if (unknownInWindow.length > 0) {
          throw new PlanningError(
            `Plan not determined: ${unknownInWindow.length} candidate charger${unknownInWindow.length === 1 ? '' : 's'} within the ` +
              `${opts.maxLegKm} km past the ${cursor.chainageKm.toFixed(0)} km mark returned no data,` +
              ' so this highway gap cannot be certified impossible over incomplete coverage.' +
              ' This is not a route verdict; no trip was saved. Retry.',
            'not_determined',
            'candidate-holes',
          );
        }
        // What the battery really covers from here, keeping the reserve.
        const reachKm = Math.max(0, Math.floor(Math.min(opts.maxLegKm,
          (effectiveDeparture(cursor, opts) - opts.minArrivalSocPct) / 100 * usableKwh(vehicle) * 1000 / vehicle.whPerKm) + 1e-6));
        throw new PlanningError(
          `No usable charger within ${reachKm} km past the ${cursor.chainageKm.toFixed(0)} km mark. ` +
            `The highway gap exceeds the ${reachKm} km safe running range.` +
            (measured.size > 0 ? ' Checked against the real road distance between chargers.' : ''),
          'infeasible',
        );
      }
      chosen.push(next);
      cursor = {
        chainageKm: next.cand.candidate.chainageKm,
        detourKm: next.cand.candidate.offRouteKm,
        // charge at the previous point covered this leg: arrive with the buffer
        socPct: next.arriveSocPct,
        isOrigin: false,
        stationId: next.cand.candidate.stationId,
      };
    }
    return chosen;
  };

  // Legs that stay the same between passes are not asked for twice.
  const roads = new Map<string, Promise<RouteResult>>();
  const measuringRouter = {
    route: (from: Coords, to: Coords, signal?: AbortSignal, via?: Coords[],
      routeOptions?: Parameters<OsrmRouter['route']>[4]): Promise<RouteResult> => {
      const key = `${from.lat},${from.lon}>${to.lat},${to.lon}`;
      let road = roads.get(key);
      if (!road) {
        road = deps.router.route(from, to, signal, via, routeOptions);
        roads.set(key, road);
      }
      return road;
    },
  } as unknown as OsrmRouter;

  /**
   * Choose stops, measure the real roads between them, and choose again when a
   * road turned out longer than the car can cover. The map estimate is only
   * ever a starting point: a leg that misses by a kilometre costs that one
   * choice, not the whole trip.
   */
  const settleStops = async (opts: ResolvedPlanOptions): Promise<{
    chosen: ChosenStop[]; certifiedRoute: CertifiedRouteLegs; passWarnings: string[];
  }> => {
    const measured: MeasuredLegs = new Map();
    for (let pass = 1; ; pass += 1) {
      const passWarnings: string[] = [];
      const chosen = await selectStops(opts, measured, passWarnings);
      let certifiedRoute: CertifiedRouteLegs;
      try {
        certifiedRoute = await certifySelectedRouteLegs(measuringRouter, route, origin, destination,
          opts.via, chosen.map((c) => ({ stationId: c.cand.candidate.stationId,
            label: c.cand.view.name, coords: { lat: c.cand.candidate.lat, lon: c.cand.candidate.lon },
            chainageKm: c.cand.candidate.chainageKm })), hooks.signal);
      } catch (err) {
        if (isAbortLike(err)) throw err;
        throw new PlanningError(
          `The selected stop sequence failed actual road certification: ${
            err instanceof Error ? err.message : String(err)}`,
          'not_determined', 'route-leg',
        );
      }
      let from: number | undefined;
      let short: CertifiedRouteLeg | null = null;
      for (const leg of certifiedRoute.legs) {
        const key = legKey(from, leg.stationId);
        const isNews = measured.get(key) !== leg.distanceKm;
        measured.set(key, leg.distanceKm);
        const depart = from === undefined ? opts.startSocPct
          : opts.targetSoc !== undefined ? Math.max(opts.targetSoc, opts.minArrivalSocPct)
            : opts.absoluteMaxSocPct;
        if (isNews && !legFeasible(leg.distanceKm, depart, opts, vehicle)) short ??= leg;
        from = leg.stationId ?? undefined;
      }
      // finalize() still judges the last word on energy for every leg.
      if (!short || pass >= MAX_ROAD_PASSES) return { chosen, certifiedRoute, passWarnings };
    }
  };

  let settled: Awaited<ReturnType<typeof settleStops>>;
  let settledOpts = opts;
  try {
    settled = await settleStops(opts);
  } catch (err) {
    // The usual ceiling spares the slow last few percent. When the trip needs
    // them to exist at all, use them, unless the caller set a ceiling.
    const canTopUp = opts.targetSoc === undefined && opts.absoluteMaxSocPct === DEFAULT_PLAN_OPTIONS.absoluteMaxSocPct;
    if (!canTopUp || !(err instanceof PlanningError) || err.code !== 'infeasible') throw err;
    settledOpts = { ...opts, absoluteMaxSocPct: 100 };
    settled = await settleStops(settledOpts);
  }
  const { chosen, certifiedRoute } = settled;
  warnings.push(...settled.passWarnings);
  const routedByStation = new Map(certifiedRoute.legs
    .filter((leg) => leg.stationId !== null)
    .map((leg) => [leg.stationId as number, leg]));
  for (const c of chosen) {
    const leg = routedByStation.get(c.cand.candidate.stationId);
    if (leg) { c.legKm = leg.distanceKm; c.routedLeg = leg; }
  }
  const stops = finalize(chosen, totalKm, route, settledOpts, vehicle, warnings, certifiedRoute);
  const totals = computeTotals(stops, totalKm, route, settledOpts, vehicle, certifiedRoute);

  const status: PlanStatus = corridor.failedSamples.length > 0 || unknownCandidates.size > 0 ? 'degraded' : 'ok';
  const plan: TripPlan = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    origin,
    destination,
    ...(opts.via.length > 0 ? { via: opts.via.map(place => ({ ...place })) } : {}),
    vehicle: vehicleMeta,
    startSocPct: opts.startSocPct,
    status,
    source: 'live',
    routeDistanceKm: certifiedRoute.totalDistanceKm,
    routeDurationMin: certifiedRoute.totalDurationMin,
    geometry: certifiedRoute.geometry,
    stops,
    totals,
    stationsSeen: corridor.stationsSeen,
    search: {
      mode: smart ? 'smart' : 'thorough',
      candidatesFound: corridor.candidates.length,
      candidatesChecked: hooks.stats.candidatesProcessed - processedBaseline,
    },
    warnings,
    // AI flow only: candidate summary WITHOUT occupancy (usable plugs are
    // offered; the AI is never told which are occupied).
    ...(opts.includeCandidates
      ? { candidates: usable.map(toAiCandidate) }
      : {}),
  };
  return { plan, usableCandidates: usable, route, routeAttempts: [] };
}

/** AI-safe candidate projection: no plug occupancy, no health detail. */
function toAiCandidate(c: Candidate): PlanCandidate {
  const ccs2Rows = c.view.chargers.flatMap(ch => ch.plugs
    .filter(p => connectorSlug(p.type) === 'ccs2' && connectorSlug(ch.type) === 'dc')
    .map(p => ({ charger: ch, plug: p })));
  const eligibleCount = ccs2Rows.filter(row => !row.plug.contradiction && USABLE_EVIDENCE_HEALTH.has(row.plug.health)).length;
  const contradictionCount = ccs2Rows.filter(row => row.plug.contradiction).length;
  return {
    stationId: c.candidate.stationId,
    name: c.view.name,
    brand: c.view.brand,
    chainageKm: round1(c.candidate.chainageKm),
    offRouteKm: round1(c.candidate.offRouteKm),
    city: c.view.city,
    rating: c.view.rating,
    reviewCount: c.view.reviewCount,
    maxKw: c.selectedCharger ? c.selectedCharger.kw : c.summary.maxKw,
    pricePerKwh: c.selectedCharger ? c.selectedCharger.pricePerKwh : c.summary.pricePerKwh,
    ...(c.selectedCharger ? { selectedCharger: c.selectedCharger } : {}),
    evidence: {
      fetchedAt: c.view.fetchedAt,
      hours: c.view.hours,
      openText: c.view.openText,
      address: c.view.address,
      accessType: c.view.accessType ?? null,
      stationUrl: c.view.stationUrl,
      navUrl: c.view.navUrl,
      amenities: c.view.amenities,
      reliability: null,
      reliabilityNote: 'No verified reliability score is available.',
      ccs2EligibleCount: eligibleCount,
      ccs2ContradictionCount: contradictionCount,
      chargers: c.view.chargers.map(ch => ({
        chargerId: ch.chargerId, name: ch.name, type: ch.type,
        kw: Number.isFinite(ch.kw) && ch.kw > 0 ? ch.kw : null,
        pricePerKwh: ch.pricePerKwh, lastUsedOn: ch.lastUsedOn,
      })),
    },
  };
}

const USABLE_EVIDENCE_HEALTH: ReadonlySet<string> = new Set(['working-free', 'working-occupied', 'finishing']);

/**
 * Pick the next stop from `cursor`:
 * candidates in (pos, pos+maxLegKm]; origin cursor must reach on its
 * current SoC, a station cursor may charge up to absoluteMaxSocPct first.
 */
function chooseNextStop(
  usable: Candidate[],
  cursor: Cursor,
  opts: ResolvedPlanOptions,
  vehicle: VehicleConfig,
  warnings: string[],
  measured?: MeasuredLegs,
): ChosenStop | null {
  const hop = (c: Candidate): { cand: Candidate; legKm: number } | null => {
    const legKm = legKmBetween(cursor, c.candidate.chainageKm, c.candidate.offRouteKm,
      measured, c.candidate.stationId);
    if (legKm > opts.maxLegKm || legKm <= 1) return null;
    if (cursor.isOrigin) {
      // cannot charge before the first stop
      if (!legFeasible(legKm, cursor.socPct, opts, vehicle)) return null;
      return { cand: c, legKm };
    }
    // charging at the cursor can cover the hop only up to the absolute max
    if (!legFeasible(legKm, effectiveDeparture(cursor, opts), opts, vehicle)) {
      return null;
    }
    return { cand: c, legKm };
  };

  const inWindow = usable
    .filter((c) => c.candidate.chainageKm > cursor.chainageKm + 1)
    .map(hop)
    .filter((x): x is { cand: Candidate; legKm: number } => x !== null);
  if (inWindow.length === 0) return null;

  let pool = inWindow.filter((x) => x.cand.candidate.offRouteKm <= opts.primaryDetourKm);
  if (pool.length === 0) {
    pool = inWindow;
    warnings.push(
      `All usable chargers past the ${cursor.chainageKm.toFixed(0)} km mark sit more than ${opts.primaryDetourKm} km off-route.`,
    );
  }

  // Prefer 250-300 km legs when they exist.
  const zone = pool.filter((x) => x.legKm >= opts.preferredLegMinKm && x.legKm <= opts.maxLegKm);
  const target = zone.length > 0 ? zone : pool;

  // Farthest progress first; brand preference in a tight cluster.
  const far = target.reduce((m, x) => (x.legKm > m.legKm ? x : m));
  const cluster = target
    .filter((x) => far.legKm - x.legKm <= opts.brandClusterKm)
    .sort((a, b) => {
      const br = BRAND_ORDER[a.cand.view.brand] - BRAND_ORDER[b.cand.view.brand];
      if (br !== 0) return br;
      const d = a.cand.candidate.offRouteKm - b.cand.candidate.offRouteKm;
      if (d !== 0) return d;
      const r = (a.cand.view.rating ?? 0) - (b.cand.view.rating ?? 0);
      if (r !== 0) return -r;
      const aKw = a.cand.selectedCharger?.kw ?? a.cand.summary.maxKw ?? 0;
      const bKw = b.cand.selectedCharger?.kw ?? b.cand.summary.maxKw ?? 0;
      const kw = aKw - bKw;
      if (kw !== 0) return -kw;
      return a.cand.candidate.stationId - b.cand.candidate.stationId;
    }) as Array<{ cand: Candidate; legKm: number }>;

  const best = cluster[0];
  if (!best) return null;

  // Arrive SoC: charge at the cursor covers exactly this leg + buffer.
  const depart = effectiveDeparture(cursor, opts);
  const arriveSocPct = opts.targetSoc !== undefined
    ? socAfterDriving(best.legKm, depart, vehicle)
    : cursor.isOrigin
      ? socAfterDriving(best.legKm, cursor.socPct, vehicle)
      : opts.minArrivalSocPct + 2;
  return { cand: best.cand, legKm: best.legKm, arriveSocPct };
}

/** Per-stop charge/price/time numbers, consistent with the selection pass. */
export function finalize(
  chosen: ChosenStop[],
  totalKm: number,
  route: { distanceKm: number; durationMin: number },
  opts: ResolvedPlanOptions,
  vehicle: VehicleConfig,
  warnings: string[],
  certified?: CertifiedRouteLegs,
): PlanStop[] {
  const routedByStation = new Map((certified?.legs ?? [])
    .filter((leg) => leg.stationId !== null)
    .map((leg) => [leg.stationId as number, leg]));
  const stops: PlanStop[] = [];
  let etaMin = 0;
  let departureSoc = opts.startSocPct;

  for (let i = 0; i < chosen.length; i += 1) {
    const cur = chosen[i] as ChosenStop;
    const routed = cur.routedLeg ?? routedByStation.get(cur.cand.candidate.stationId);
    if (certified && routed === undefined) {
      throw new PlanningError(`Missing actual road certificate for stop ${cur.cand.candidate.stationId}.`,
        'not_determined', 'route-leg');
    }
    const legKm = routed?.distanceKm ?? cur.legKm;
    if (certified && (!Number.isFinite(legKm) || legKm < 0)) {
      throw new PlanningError('Certified road leg distance is invalid.',
        'not_determined', 'route-leg');
    }
    // Selection reserves a conservative buffer. Final numbers must carry
    // actual departure energy forward, including charge not needed at an
    // early stop, rather than resetting every later arrival to that buffer.
    if (!legFeasible(legKm, departureSoc, opts, vehicle)) {
      throw new PlanningError(
        `The leg into "${cur.cand.view.name}" cannot be completed with the requested reserve.`,
        'not_determined',
      );
    }
    const arriveSocPct = socAfterDriving(legKm, departureSoc, vehicle);

    // Charge at this stop covers the NEXT hop (or the final run to the destination).
    const nextRouted = i + 1 < chosen.length
      ? (chosen[i + 1] as ChosenStop).routedLeg ??
        routedByStation.get((chosen[i + 1] as ChosenStop).cand.candidate.stationId)
      : certified?.legs.at(-1);
    const nextLegKm = nextRouted?.distanceKm ?? (
      i + 1 < chosen.length
        ? (chosen[i + 1] as ChosenStop).cand.candidate.chainageKm -
          cur.cand.candidate.chainageKm + cur.cand.candidate.offRouteKm +
          (chosen[i + 1] as ChosenStop).cand.candidate.offRouteKm
        : certified?.legs.at(-1)?.distanceKm ??
          totalKm - cur.cand.candidate.chainageKm + cur.cand.candidate.offRouteKm);
    // Two points of comfort on top of the reserve, when the battery has room
    // for them; the reserve itself is what decides whether a leg is possible,
    // exactly as it does when the stops are chosen.
    const comfortSoc = socRequiredUncapped(nextLegKm, opts.minArrivalSocPct + 2, vehicle);
    const mustSoc = socRequiredUncapped(nextLegKm, opts.minArrivalSocPct, vehicle);

    let leaveSoc: number;
    if (opts.targetSoc !== undefined) {
      const leave = Math.max(arriveSocPct, opts.targetSoc);
      if (mustSoc > leave + 1e-6) {
        throw new PlanningError(
          `Charging to ${opts.targetSoc}% at "${cur.cand.view.name}" cannot cover the next leg with the requested reserve; the planned departure target is not sufficient.`,
          'not_determined',
        );
      }
      if (opts.targetSoc > 95) {
        warnings.push(`Charging to ${opts.targetSoc}% uses the existing working-estimate taper curve to 100%; it is not verified vehicle data.`);
      }
      leaveSoc = leave;
    } else {
      const ceiling = Math.min(opts.absoluteMaxSocPct, 100);
      if (mustSoc > ceiling + 1e-6) {
        const message = `The leg leaving "${cur.cand.view.name}" is ${nextLegKm.toFixed(0)} km. ` +
          `Leaving with ${ceiling}% would not get this car there with ${opts.minArrivalSocPct}% to spare.`;
        throw certified
          ? new PlanningError(message, 'not_determined', 'route-leg')
          : new PlanningError(message);
      }
      const neededSoc = Math.min(ceiling, comfortSoc);
      leaveSoc = Math.max(arriveSocPct, Math.min(opts.maxSocPerStopPct, neededSoc));
      if (neededSoc > opts.maxSocPerStopPct && neededSoc > arriveSocPct) {
        leaveSoc = neededSoc;
        warnings.push(
          `Charging "${cur.cand.view.name}" to ${Math.round(leaveSoc)}% (above the usual ${opts.maxSocPerStopPct}%) to cover a long leg.`,
        );
      }
    }

    const chargeKwh = Math.max(0, kwhForSocDelta(arriveSocPct, leaveSoc, vehicle));
    const chargerKw = cur.cand.selectedCharger?.kw ?? cur.cand.summary.maxKw ?? 50;
    if (cur.cand.selectedCharger == null && cur.cand.summary.maxKw == null) {
      warnings.push(`Charging time at "${cur.cand.view.name}" uses the existing 50 kW estimate because charger power is missing, not verified.`);
    }
    const chargeMin = chargeTimeMin(arriveSocPct, leaveSoc, chargerKw, vehicle);
    if (!Number.isFinite(chargeMin) || chargeMin < 0) {
      throw new PlanningError('Plan not determined: charger power does not support a finite charging-time estimate.', 'not_determined');
    }
    const pricePerKwh = cur.cand.selectedCharger ? cur.cand.selectedCharger.pricePerKwh : cur.cand.summary.pricePerKwh;
    const rawCost = pricePerKwh != null ? Math.round(chargeKwh * pricePerKwh) : null;
    const estimatedCost = rawCost != null && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : null;
    if (rawCost != null && estimatedCost == null) warnings.push(`Charging cost at "${cur.cand.view.name}" is unknown because its numeric estimate is outside the supported range.`);
    if (reliesOnFaultNotedPlugs(cur.cand.view.chargers, cur.cand.selectedCharger?.chargerId)) {
      warnings.push(faultNoteWarning(cur.cand.view.name));
    }

    etaMin += routed?.durationMin ?? legTimeMin(legKm, route);
    stops.push({
      station: cur.cand.view,
      chainageKm: round1(cur.cand.candidate.chainageKm),
      legKm: round1(legKm),
      detourKm: round1(cur.cand.candidate.offRouteKm),
      arriveSocPct: round1(arriveSocPct),
      leaveSocPct: round1(leaveSoc),
      chargeKwh: round1(chargeKwh),
      pricePerKwh,
      estPriceInr: estimatedCost,
      ...(cur.cand.selectedCharger ? { selectedCharger: cur.cand.selectedCharger } : {}),
      chargeTimeMin: Math.round(chargeMin),
      arrivalEtaMin: Math.round(etaMin),
      departureEtaMin: Math.round(etaMin + chargeMin),
    });
    etaMin += chargeMin;
    departureSoc = leaveSoc;
  }
  return stops;
}

/** Leg time proportional to OSRM's route estimate. */
function legTimeMin(legKm: number, route: { distanceKm: number; durationMin: number }): number {
  return route.distanceKm > 0 ? route.durationMin * (legKm / route.distanceKm) : 0;
}

export function computeTotals(
  stops: PlanStop[],
  totalKm: number,
  route: { distanceKm: number; durationMin: number },
  opts: ResolvedPlanOptions,
  vehicle: VehicleConfig,
  certified?: CertifiedRouteLegs,
): PlanTotals {
  const chargeMin = stops.reduce((s, x) => s + x.chargeTimeMin, 0);
  const kwh = stops.reduce((s, x) => s + x.chargeKwh, 0);
  // A known subtotal is not a trip total: an unknown tariff is not free.
  const priceSubtotal = stops.length === 0 || stops.some((s) => s.estPriceInr == null)
    ? null
    : stops.reduce((s, x) => s + (x.estPriceInr ?? 0), 0);
  const price = priceSubtotal != null && Number.isFinite(priceSubtotal) && priceSubtotal >= 0 ? priceSubtotal : null;
  // Each off-route stop requires leaving and rejoining the base route.
  // Match the proportional travel-time model already used by stop ETAs;
  // otherwise the trip total silently omits driving that its legs include.
  const driveMin = certified?.totalDurationMin ??
    route.durationMin + legTimeMin(2 * stops.reduce((sum, stop) => sum + stop.detourKm, 0), route);
  if (!Number.isFinite(chargeMin) || chargeMin < 0 || !Number.isFinite(driveMin + chargeMin)) {
    throw new PlanningError('Plan not determined: charging metadata does not support a finite trip-time estimate.', 'not_determined');
  }
  const last = stops.at(-1);
  const finalLegKm = certified?.legs.at(-1)?.distanceKm ??
    (last ? totalKm - last.chainageKm + last.detourKm : totalKm);
  if (finalLegKm > opts.maxLegKm + 1e-6 ||
      socAfterDrivingUncapped(finalLegKm, last ? last.leaveSocPct : opts.startSocPct, vehicle) <
        opts.minArrivalSocPct - 1e-6) {
    throw new PlanningError('The actual final road leg fails the reserve or safe-range check.',
      'not_determined', 'route-leg');
  }
  if (!Number.isFinite(finalLegKm) || finalLegKm < 0) {
    throw new PlanningError('Certified final road leg distance is invalid.',
      'not_determined', 'route-leg');
  }
  const finalSoc = socAfterDriving(
    finalLegKm,
    last ? last.leaveSocPct : opts.startSocPct,
    vehicle,
  );
  return {
    distanceKm: certified?.totalDistanceKm ?? totalKm,
    driveTimeMin: Math.round(driveMin),
    chargeTimeMin: Math.round(chargeMin),
    totalTimeMin: Math.round(driveMin + chargeMin),
    chargeKwh: round1(kwh),
    estPriceInr: price,
    finalSocPct: Math.round(finalSoc),
  };
}

/** Map a live Statiq station detail into the domain view (reliability: null). */
export function toStationView(
  s: StatiqStationDetail,
  fetchedAt: Date = new Date(),
): StationLiveView {
  return {
    stationId: s.stationId,
    name: s.name,
    brand: detectBrand(s.name),
    lat: s.lat,
    lon: s.lon,
    address: s.address,
    city: s.city,
    hours: s.hours,
    openText: s.openText,
    accessType: s.accessType ?? null,
    rating: s.rating ?? null,
    reviewCount: s.reviewCount ?? null,
    reliability: null, // public data has no verified reliability score
    fetchedAt: fetchedAt.toISOString(),
    amenities: s.amenities ?? [],
    stationUrl: s.stationUrl,
    navUrl: s.navUrl,
    chargers: (s.chargers ?? []).map((ch) => ({
      chargerId: ch.chargerId,
      name: ch.name,
      type: ch.type,
      kw: ch.kw,
      pricePerKwh: ch.pricePerKwh ?? null,
      lastUsedOn: ch.lastUsedOn ?? null,
      plugs: (ch.connectors ?? []).map((p) => {
        const { health, planningHealth, contradiction, faultNote } = classifyPlug(p);
        return {
          connectorId: p.connectorId,
          type: p.type,
          health,
          planningHealth, contradiction, ...(faultNote ? { faultNote } : {}),
        };
      }),
    })),
  };
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
