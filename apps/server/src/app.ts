import { hasFreshProvenance, StatiqProvenanceError } from '@indeev/core';
/**
 * IndEV HTTP API.
 *
 * - One fresh StatiqClient per planning run (single-run memo policy).
 * - Every planning run is bounded: server run budget (deadline + upstream
 *   call cap), so a request can never hold the turn indefinitely.
 * - Saved trips are minimal (station refs + geometry); station data is
 *   always fetched live when viewed.
 * - Mock mode (INDEV_MOCK=1) serves synthetic plans/stations so UI work and
 *   repeatable UI tests never touch the live upstream.
 * - The bearer token lives only in the Statiq clients; it is never logged
 *   and never appears in any response.
 */
import { Hono, type Context, type Next } from 'hono';
import { once } from 'node:events';
import {
  CountersStore,
  StoreLockCleanupError,
  StoreLockBusyError,
  STORE_LOCK_CLEANUP_WARNING,
  type SavedTrip,
  recordPlanCounter,
  createProviderFailureCollector,
  emptyProviderFailureReport,
  type ProviderFailureReport,
  OsrmRouter,
  PhotonGeocoder,
  PlanningError,
  StatiqClient,
  TripsStore,
  VehicleSelectionError,
  planTrip,
  resolveVehicle,
  VEHICLE_CATALOG,
  summarizeCcs2,
  DEFAULT_HARRIER_ENTRY_ID,
  DEFAULT_PLAN_OPTIONS,
  type PlanOptions,
  type PlanRunBudget,
  type PlanSearchMode,
  planTripDetailed,
  type ResolvedVehicle,
  type PlaceRef,
  type TripPlan,
  type VehicleSelection,
  type RunCoverageSnapshot,
  type CheckedIdHistoryStore,
  type CheckedIdHistoryLoad,
  type CheckedIdHistoryStatus,
  type CheckedIdHistoryWrite,
  routeCandidatesFor,
  routeAttemptLabel,
  announceRouteChange,
  type RouteAttempt,
  type RouteResult,
} from '@indeev/core';
import { PlanJobRegistry, type PlanJobControls } from './plan-job.js';
import { runSelective, SelectiveRunError, type FinalAnswerDiagnostic,
  type SelectiveHistoryDiagnostics } from './selective-run.js';
import { SingleRunSlot } from './run-slot.js';
import { SELECTIVE_TOOL_BUDGETS,
  type SelectiveCoverageProfile, type ToolAdmissionAggregate } from './selective-tools.js';
import { AiProviderError, chatCompletion } from './ai-provider.js';
import { publicProviderList, readRequestAi, type AiConfig } from './ai-byok.js';
import { parseTripIntent, parseTripIntentRequest,
  TripIntentError, type TripIntentCall } from './trip-intent.js';
import type { AiToolCall } from './ai-provider.js';
import type { HostStationEvidence } from './host-connector-evidence.js';
import { DEFAULT_ALLOWED_WEB_ORIGINS } from './env.js';
import { validSavedPlanMetadata } from './saved-plan-validation.js';
import { buildCheckedIdScopeKey } from './checked-id-scope.js';

export interface CheckedIdHistoryRunDiagnostics {
  load: CheckedIdHistoryStatus;
  save: CheckedIdHistoryStatus | 'not_attempted';
  added: number;
  priorCheckedCount: number;
  recordedCount: number;
}


export interface AppDeps {
  /** Creates a fresh Statiq client for one planning run. The optional
   *  opts carry an EXPLICIT per-launch retry override (env-configured)
   *  and, for long jobs, the run's own deadline. Sync callers omit the
   *  deadline so the launch default remains unchanged. */
  createStatiq: (opts?: { retries?: number; deadlineMs?: number }) => StatiqClient;
  router: OsrmRouter;
  geocoder: PhotonGeocoder;
  trips: TripsStore;
  counters: CountersStore;
  mock: boolean;
  /** Sanitized run summary plus bounded, completion-only failure evidence. */
  onRunComplete?: (
    outcome: string,
    upstreamCalls: number,
    providerFailures?: ProviderFailureReport,
  ) => void;
  /** Private host-only diagnostic sink. Carries bounded reason codes and
   *  counts, never model output, prompts, headers or public API fields. */
  onPlanRunEvent?: (event: {
    outcome: string;
    hostReasons: Array<{ stationId: number; reasons: string[] }>;
    detailChecksStarted: number;
    detailChecksSettled: number;
    finalAnswerEvents?: FinalAnswerDiagnostic[];
    stationDiagnostics?: HostStationEvidence[];
    coverageProfile: SelectiveCoverageProfile;
    hostReasonsTotal: number;
    stationEvidence: { total: number; sampled: number; omitted: number; sampleLimit: number };
    matchedRuleCounts: Record<string, number>;
    capStateCounts: Record<string, number>;
    hostReasonsOmitted: number;
    toolAdmission: ToolAdmissionAggregate;
    coverage: { normalTurns: number; finalTurns: number;
      maxUniqueIds: number; admittedUniqueIds: number; unusedUniqueIds: number };
    noFitDeclared: boolean;
    history?: CheckedIdHistoryRunDiagnostics;
    runHistory?: SelectiveHistoryDiagnostics;
    modelOutputLimitCutoffs?: number;
    modelOutputLimitRecoveries?: number;
  }) => void;
  selectiveProfile?: SelectiveCoverageProfile;
  /** Optional IDs-only checked-station history. Absent means unchanged behavior. */
  checkedIdHistory?: CheckedIdHistoryStore;
  /** AI planning config: all three set = enabled. Off by default. */
  ai?: { baseUrl: string; apiKey: string; model: string };
  /** Injectable provider transport (tests capture the outgoing request). */
  aiFetch?: typeof fetch;
  /** Injectable for tests; defaults to the real provider call. */
  aiCall?: (messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>, signal?: AbortSignal) => Promise<string>;
  /** Injectable tool-call transport for isolated tests; production uses the
   *  real OpenAI-compatible provider inside the selective engine. */
  aiToolCall?: AiToolCall;
  /**
   * EXPLICIT bounded planning-budget override (operator-supplied, e.g. for
   * a coordinated acceptance). Absent = SERVER_RUN_BUDGET defaults,
   * byte-identical to before; present = validated by loadEnv at boot.
   * Never raised automatically - only an explicit launch choice.
   */
  planRunBudget?: PlanRunBudget;
  /** Explicit per-launch client retry override (0..3, validated); the
   *  StatiqClient default (2) applies when absent. */
  statiqRetries?: number;
  /**
   * Per-launch instance identity (a launcher-generated UUID): echoed in
   * /api/health as `launchId` so a launcher can gate on ITS OWN server
   * instance. NOT a credential; absent = null in health (plain dev
   * launches need no identity). This is the provenance gate that killed
   * the unrelated-same-mode-server acceptance race.
   */
  launchId?: string;
  /** Exact browser origins allowed to mutate/consume providers locally. */
  allowedWebOrigins?: readonly string[];
  /**
   * Hosted (serverless) deployment. Requests are short-lived and instances
   * are not shared, so: process-local jobs are refused (the client plans
   * synchronously), saved trips live on the user's device instead of the
   * server disk, and the request's own host is accepted as same-origin.
   */
  hosted?: boolean;
}

/** Server-side bounds for a planning request. */
/** 800 = one full 700-station details series plus corridor marker samples
 *  (worker details-bulk accepts 1..700 per request, live 23 Nov 2026). */
export const SERVER_RUN_BUDGET = { deadlineMs: 4 * 60_000, maxUpstreamCalls: 800 };

const PLANNING_CODE_TO_STATUS: Record<string, number> = {
  not_determined: 422,
  no_route: 422,
  infeasible: 422,
};

/**
 * Fine-grained audit outcome for a planning error: code plus cause when we
 * have one (e.g. not_determined:throttled, not_determined:budget-exhausted)
 * so throttled runs stay distinguishable from coverage holes afterwards.
 */
function auditOutcomeFor(err: unknown): string {
  if (err instanceof PlanningError) {
    return err.cause ? `${err.code}:${err.cause}` : err.code;
  }
  return 'error';
}

/**
 * Admit only OWN, finite, nonnegative numeric fields plus the explicit
 * boolean. A malformed snapshot is rejected outright: it must never be
 * presented as truth. No inherited keys, strings, NaN or negatives.
 */
function validatedCoverage(value: unknown): RunCoverageSnapshot | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  const own = (key: string): unknown =>
    Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  const num = (key: string): number | undefined => {
    const v = own(key);
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const samplesPlanned = num('samplesPlanned');
  const samplesCompleted = num('samplesCompleted');
  const samplesOk = num('samplesOk');
  const samplesFailed = num('samplesFailed');
  const candidatesPlanned = num('candidatesPlanned');
  const candidatesProcessed = num('candidatesProcessed');
  const candidatesDetailed = num('candidatesDetailed');
  const observedAttempts = num('observedAttempts');
  const maxAttempts = num('maxAttempts');
  const unconfirmedReservations = num('unconfirmedReservations');
  const remainingCalls = num('remainingCalls');
  const remainingEstimateMs = num('remainingEstimateMs');
  const pacePerCallMs = num('pacePerCallMs');
  const candidateInventoryComplete = own('candidateInventoryComplete');
  if (typeof candidateInventoryComplete !== 'boolean' ||
      samplesPlanned === undefined || samplesCompleted === undefined ||
      samplesOk === undefined || samplesFailed === undefined ||
      candidatesPlanned === undefined || candidatesProcessed === undefined ||
      candidatesDetailed === undefined || observedAttempts === undefined ||
      maxAttempts === undefined || unconfirmedReservations === undefined ||
      remainingCalls === undefined || remainingEstimateMs === undefined ||
      pacePerCallMs === undefined) return undefined;
  return {
    samplesPlanned, samplesCompleted, samplesOk, samplesFailed,
    candidatesPlanned, candidatesProcessed, candidatesDetailed,
    candidateInventoryComplete,
    observedAttempts, maxAttempts, unconfirmedReservations,
    remainingCalls, remainingEstimateMs, pacePerCallMs,
  };
}

function safeUpstreamCalls(statiq: StatiqClient): number {
  // Optional observability must never turn a valid request into a 500.
  try {
    const observer = (statiq as unknown as { upstreamCallsMade?: unknown }).upstreamCallsMade;
    if (typeof observer !== 'function') return 0;
    const value = (observer as () => unknown).call(statiq);
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

function completeRun(
  deps: AppDeps,
  outcome: string,
  upstreamCalls: number,
  evidence: ProviderFailureReport = emptyProviderFailureReport(),
): void {
  // The observer is diagnostic only; its failure cannot change a response.
  try { deps.onRunComplete?.(outcome, upstreamCalls, evidence); } catch { /* ignored */ }
}

function emitPlanRunEvent(
  deps: AppDeps,
  outcome: string,
  diagnostics: { hostReasons: Array<{ stationId: number; reasons: string[] }>;
    detailChecksStarted: number; detailChecksSettled: number;
    finalAnswerEvents?: FinalAnswerDiagnostic[];
    stationDiagnostics?: HostStationEvidence[];
    coverageProfile: SelectiveCoverageProfile;
    hostReasonsTotal: number;
    stationEvidence: { total: number; sampled: number; omitted: number; sampleLimit: number };
    matchedRuleCounts: Record<string, number>;
    capStateCounts: Record<string, number>;
    hostReasonsOmitted: number;
    toolAdmission: ToolAdmissionAggregate;
    coverage: { normalTurns: number; finalTurns: number;
      maxUniqueIds: number; admittedUniqueIds: number; unusedUniqueIds: number };
    noFitDeclared: boolean;
    modelOutputLimitCutoffs: number; modelOutputLimitRecoveries: number },
  history?: CheckedIdHistoryRunDiagnostics,
  runHistory?: SelectiveHistoryDiagnostics,
): void {
  try {
    deps.onPlanRunEvent?.({
      outcome,
      hostReasons: diagnostics.hostReasons.slice(0, 25),
      coverageProfile: diagnostics.coverageProfile,
      hostReasonsTotal: diagnostics.hostReasonsTotal,
      stationEvidence: diagnostics.stationEvidence,
      matchedRuleCounts: diagnostics.matchedRuleCounts,
      capStateCounts: diagnostics.capStateCounts,
      hostReasonsOmitted: diagnostics.hostReasonsOmitted,
      detailChecksStarted: diagnostics.detailChecksStarted,
      toolAdmission: diagnostics.toolAdmission,
      coverage: diagnostics.coverage,
      noFitDeclared: diagnostics.noFitDeclared,
      modelOutputLimitCutoffs: diagnostics.modelOutputLimitCutoffs,
      modelOutputLimitRecoveries: diagnostics.modelOutputLimitRecoveries,
      detailChecksSettled: diagnostics.detailChecksSettled,
      ...(diagnostics.finalAnswerEvents && diagnostics.finalAnswerEvents.length > 0
        ? { finalAnswerEvents: diagnostics.finalAnswerEvents.slice(0, 5) } : {}),
      ...(diagnostics.stationDiagnostics && diagnostics.stationDiagnostics.length > 0
        ? { stationDiagnostics: diagnostics.stationDiagnostics.slice(0, 20) } : {}),
      ...(history ? { history } : {}),
      ...(runHistory ? { runHistory } : {}),
    });
  } catch { /* diagnostics never alter the run */ }
}

/** Validated, caller-owned inputs for one live AI-plan run. */
interface LivePlanParams {
  origin: PlaceRef;
  destination: PlaceRef;
  via: readonly PlaceRef[];
  maxChargerKw: number | undefined;
  startSocPct: number | undefined;
  reservePct: number | undefined;
  targetSoc: number | undefined;
  resolved: ResolvedVehicle;
  customRequest: string | undefined;
  /** Per-run AI config (a device key from the request). Lives only in this
   *  in-memory params object for the run; never persisted or reported. */
  ai?: AiConfig;
  /** 'ai' = selective AI run (default); 'planner' = rules-only long job. */
  engine?: 'ai' | 'planner';
  searchMode?: PlanSearchMode;
}

interface AiPlanEnvelope {
  plan: TripPlan;
  ai: { applied: boolean; notes?: string; reason?: string };
}

/**
 * Rules-only long job: the deterministic planner under the job's own
 * budget/signal with live progress. Used for THOROUGH searches that check
 * every corridor candidate, which cannot fit the sync deadline on long
 * highways. Never reaches an AI provider.
 */
async function runLivePlannerJob(
  deps: AppDeps,
  statiqRetries: number | undefined,
  params: LivePlanParams,
  controls: PlanJobControls,
): Promise<AiPlanEnvelope> {
  const statiq = deps.createStatiq({ retries: statiqRetries, deadlineMs: controls.budget.deadlineMs });
  const providerFailures = createProviderFailureCollector();
  const options: PlanOptions = {
    runBudget: controls.budget,
    via: params.via,
    searchMode: params.searchMode ?? 'thorough',
    ...(params.maxChargerKw === undefined ? {} : { maxChargerKw: params.maxChargerKw }),
    ...(params.startSocPct === undefined ? {} : { startSocPct: params.startSocPct }),
    ...(params.reservePct === undefined ? {} : { reservePct: params.reservePct }),
    ...(params.targetSoc === undefined ? {} : { targetSoc: params.targetSoc }),
  };
  try {
    const { plan } = await planTripDetailed(
      { router: deps.router, statiq, vehicle: params.resolved.config, resolvedVehicle: params.resolved,
        failureCollector: providerFailures },
      params.origin, params.destination, options,
      { signal: controls.signal, onProgress: controls.onProgress },
    );
    if (controls.signal?.aborted) throw new Error('aborted');
    await recordPlanCounter(deps.counters, plan);
    completeRun(deps, 'ok', safeUpstreamCalls(statiq), providerFailures.snapshot());
    return { plan, ai: { applied: false, reason: 'Rules-only thorough search: every corridor charger was checked live.' } };
  } catch (err) {
    completeRun(deps, auditOutcomeFor(err), safeUpstreamCalls(statiq), providerFailures.snapshot());
    throw err;
  }
}

/**
 * AI mode gets ONE retry on another road route, so a fallback can never
 * multiply model spend by more than two. The rules-only planner may walk up
 * to three routes because a retry there costs no model calls.
 */
const AI_ROUTE_ATTEMPTS = 2;
/** A second AI attempt below this much remaining wall budget is not worth
 *  starting: it would be cut off mid-run and spend tokens for nothing. */
const AI_RETRY_MIN_DEADLINE_MS = 90_000;

/**
 * Only a run that certified NO feasible plan on this route is a verdict about
 * the road route. A provider refusal, a protocol failure, an abort or an
 * upstream stop says nothing about the route's chargers and is never retried
 * here.
 */
function shouldRetryAiOnAnotherRoute(err: unknown): boolean {
  return err instanceof SelectiveRunError && err.diagnostics.noFitDeclared === true;
}

/**
 * The single live path shared by the sync endpoint and long-running jobs.
 * Only the caller-owned budget, signal and progress sink differ; one fresh
 * paced client is created per run and every attempt is audited.
 */
async function runLiveAiPlan(
  deps: AppDeps,
  statiqRetries: number | undefined,
  params: LivePlanParams,
  controls: PlanJobControls,
): Promise<AiPlanEnvelope> {
  const statiq = deps.createStatiq({ retries: statiqRetries, deadlineMs: controls.budget.deadlineMs });
  const planOptions: PlanOptions = {
    runBudget: controls.budget,
    via: params.via,
    ...(params.maxChargerKw === undefined ? {} : { maxChargerKw: params.maxChargerKw }),
    ...(params.startSocPct === undefined ? {} : { startSocPct: params.startSocPct }),
    ...(params.reservePct === undefined ? {} : { reservePct: params.reservePct }),
    ...(params.targetSoc === undefined ? {} : { targetSoc: params.targetSoc }),
  };
  const safeRange = params.resolved.realWorldRangeKm;
  if (safeRange != null && Number.isFinite(safeRange)) {
    planOptions.maxLegKm = Math.min(planOptions.maxLegKm ?? DEFAULT_PLAN_OPTIONS.maxLegKm, safeRange);
  }
  const coverageProfile = deps.selectiveProfile ?? 'standard20';
  const historyStore = deps.checkedIdHistory;
  let historyLoad: CheckedIdHistoryLoad = { status: 'unavailable', checkedIds: [] };
  let scopeKey: string | null = null;
  try {
    if (historyStore !== undefined && !deps.mock) {
      scopeKey = buildCheckedIdScopeKey({ origin: params.origin, destination: params.destination,
        via: params.via, resolved: params.resolved, planOptions,
        coverageProfile, customRequest: params.customRequest });
      historyLoad = await historyStore.load(scopeKey);
    }
  } catch {
    historyLoad = { status: 'unavailable', checkedIds: [] };
  }
  const checkedThisRun = new Set<number>();
  let historySave: CheckedIdHistoryWrite | undefined;
  let historyPersisted = false;
  const historyDiag = (): CheckedIdHistoryRunDiagnostics => ({
    load: historyLoad.status,
    save: historySave?.status ?? 'not_attempted',
    added: historySave?.added ?? 0,
    priorCheckedCount: historyLoad.status === 'active' ? historyLoad.checkedIds.length : 0,
    recordedCount: checkedThisRun.size,
  });
  const persistHistory = async (): Promise<void> => {
    if (historyPersisted || historyStore === undefined || scopeKey === null || checkedThisRun.size === 0) return;
    historyPersisted = true;
    try {
      historySave = await historyStore.record(scopeKey, [...checkedThisRun]);
    } catch {
      historySave = { ok: false, status: 'unavailable', added: 0 };
    }
  };
  const progress = {
    samplesPlanned: 0, samplesCompleted: 0, samplesOk: 0, samplesFailed: 0,
    candidatesPlanned: 0, candidatesProcessed: 0, candidatesDetailed: 0,
    candidateInventoryComplete: false, scanMs: 0, detailsStartedAt: null,
  };
  const startedAt = Date.now();
  /** Routes dropped on a route-level verdict, in order (plan evidence). */
  const routesTried: RouteAttempt[] = [];
  /** One line per failed attempt, used only to explain a final failure. */
  const routeNotes: string[] = [];
  let attemptsMade = 0;
  try {
    // Same route fallback as the rules planner, capped at ONE retry: the
    // fastest road route first, then a single alternative. AI mode is
    // expensive per attempt, so it never walks a third route.
    const routes = await routeCandidatesFor(
      deps.router, params.origin, params.destination, params.via, controls.signal, AI_ROUTE_ATTEMPTS,
    );
    for (let attempt = 0; attempt < routes.length; attempt++) {
    const route = routes[attempt] as RouteResult;
    const routeLabel = routeAttemptLabel(attempt, routes.length);
    // The retry runs inside what is LEFT of the same run budget.
    const attemptBudget: PlanRunBudget = attempt === 0 ? controls.budget : {
      deadlineMs: Math.max(0, controls.budget.deadlineMs - (Date.now() - startedAt)),
      maxUpstreamCalls: controls.budget.maxUpstreamCalls,
    };
    attemptsMade = attempt + 1;
    try {
    const run = await runSelective({
      ai: { ...(params.ai ?? deps.ai!), ...(deps.aiFetch ? { fetchImpl: deps.aiFetch } : {}) },
      router: deps.router, statiq,
      aiToolCall: deps.aiToolCall,
      origin: params.origin, destination: params.destination, via: params.via,
      resolved: params.resolved, planOptions, route,
      customRequest: params.customRequest, budget: attemptBudget,
      coverageProfile,
      history: { available: historyLoad.status === 'active',
        priorCheckedIds: historyLoad.checkedIds },
      signal: controls.signal,
      onFreshDetailSuccess: (stationId) => { checkedThisRun.add(stationId); },
      onStage: (stage, processed, planned, counts) => {
        if (stage === 'discovery') {
          progress.samplesCompleted = processed;
          progress.samplesPlanned = planned;
          if (counts) {
            progress.samplesOk = counts.ok;
            progress.samplesFailed = counts.failed;
          }
        } else if (stage === 'shortlist') {
          progress.candidatesPlanned = planned;
          progress.candidateInventoryComplete = true;
          if (counts) {
            progress.samplesOk = counts.ok;
            progress.samplesFailed = counts.failed;
          }
        } else if (stage === 'details') {
          progress.candidatesProcessed = processed;
        }
        controls.onProgress?.({ ...progress });
      },
    });
    progress.samplesOk = run.diagnostics.samplesOk;
    progress.samplesFailed = run.diagnostics.samplesFailed;
    progress.candidatesDetailed = run.diagnostics.candidatesDetailed;
    if (controls.signal?.aborted) throw new Error('aborted');
    routesTried.push({ index: attempt + 1, label: routeLabel, distanceKm: route.distanceKm,
      durationMin: route.durationMin, outcome: 'used' });
    run.plan.routeCandidates = [...routesTried];
    announceRouteChange(run.plan, routesTried);
    // Counts are recorded only after a fully validated final plan.
    await recordPlanCounter(deps.counters, run.plan);
    completeRun(deps, 'ok',
      Math.max(run.diagnostics.observedAttempts, safeUpstreamCalls(statiq)),
      run.diagnostics.failures);
    await persistHistory();
    emitPlanRunEvent(deps, 'ok', run.diagnostics, historyDiag(), run.diagnostics.history);
    return { plan: run.plan, ai: { applied: true, ...(run.notes ? { notes: run.notes } : {}) } };
    } catch (err) {
      const next = routes[attempt + 1];
      const reason = err instanceof Error ? err.message : 'no certified feasible plan';
      routeNotes.push(`${routeLabel} (${Math.round(route.distanceKm)} km): ${reason}`);
      if (!next || controls.signal?.aborted || !shouldRetryAiOnAnotherRoute(err)) throw err;
      routesTried.push({ index: attempt + 1, label: routeLabel, distanceKm: route.distanceKm,
        durationMin: route.durationMin, outcome: 'infeasible', reason });
      const remainingMs = controls.budget.deadlineMs - (Date.now() - startedAt);
      if (remainingMs < AI_RETRY_MIN_DEADLINE_MS) {
        // Honest: an alternative route existed but the run could not afford
        // a second attempt inside its own budget.
        if (err instanceof Error) {
          err.message = `${err.message} ${routeAttemptLabel(attempt + 1, routes.length)} ` +
            `(${Math.round(next.distanceKm)} km) was ` +
            `not tried: only ${Math.max(0, Math.round(remainingMs / 1000))}s of the run budget ` +
            `was left, short of the ${AI_RETRY_MIN_DEADLINE_MS / 1000}s a second attempt needs.`;
        }
        throw err;
      }
      continue;
    }
    }
    throw new Error('No road route could be planned');
  } catch (err) {
    await persistHistory();
    if (controls.signal?.aborted) throw new Error('aborted');
    // An AI provider refusal (402 no credits, 401 bad key, 429...) is named
    // as such so the UI never blames the charger data for it.
    const aiFailed = err instanceof AiProviderError
      || (err instanceof SelectiveRunError && err.cause instanceof AiProviderError);
    const failure = err instanceof PlanningError
      ? err
      : new PlanningError(
          planningFailureMessage(err),
          'not_determined',
          aiFailed ? 'ai-provider' : undefined,
        );
    if (attemptsMade > 1 && routeNotes.length > 0) {
      failure.message = `${failure.message} Road routes tried: ${routeNotes.join('; ')}.`;
    }
    const diag = err instanceof SelectiveRunError ? err.diagnostics : null;
    if (diag) {
      progress.samplesOk = diag.samplesOk;
      progress.samplesFailed = diag.samplesFailed;
      progress.candidatesDetailed = diag.candidatesDetailed;
    }
    failure.coverage ??= {
      ...progress,
      observedAttempts: diag?.observedAttempts ?? safeUpstreamCalls(statiq),
      maxAttempts: diag?.maxAttempts ?? controls.budget.maxUpstreamCalls,
      unconfirmedReservations: diag?.unconfirmedReservations ?? 0,
      // Remaining budget capacity, NOT a claim about calls still required.
      remainingCalls: diag?.remainingBudget ?? 0,
      remainingEstimateMs: 0,
      pacePerCallMs: 0,
    };
    completeRun(deps, auditOutcomeFor(failure),
      diag?.observedAttempts ?? safeUpstreamCalls(statiq),
      diag?.failures ?? emptyProviderFailureReport());
    if (diag) emitPlanRunEvent(deps, auditOutcomeFor(failure), diag, historyDiag(), diag.history);
    throw failure;
  } finally {
    await persistHistory();
  }
}

/** Long jobs get a finite continuous budget that can cover a full corridor;
 *  the 4-minute sync default is deliberately not reused or reset per poll. */
const JOB_RUN_BUDGET: PlanRunBudget = { deadlineMs: 30 * 60_000, maxUpstreamCalls: 1500 };
const JOB_MAX_ACTIVE = 1;
const JOB_MAX_RETAINED = 20;
/**
 * Only an authored message may reach the client. A SelectiveRunError is built
 * by our own run code; any other exception can carry upstream text or request
 * data, so it is replaced with a fixed sentence.
 */
export function planningFailureMessage(err: unknown): string {
  return err instanceof SelectiveRunError
    ? err.message
    : 'The selective run did not determine a certified plan.';
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const allowedWebOrigins = new Set(deps.allowedWebOrigins ?? DEFAULT_ALLOWED_WEB_ORIGINS);
  // Hosted: the page and the API share one https host, so the browser's
  // Origin must equal exactly https://<the Host this request arrived on>.
  const hostedSameOrigin = (c: Context, origin: string): boolean => {
    if (!deps.hosted) return false;
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host');
    return typeof host === 'string' && host.length > 0 && origin === `https://${host}`;
  };

  const browserGate = (requireJson: boolean) => async (c: Context, next: Next) => {
    // Fetch Metadata can identify a browser subresource even when no-cors
    // omits Origin. Check it independently of Origin; nonbrowser clients
    // that send neither header remain supported.
    const fetchSite = c.req.header('sec-fetch-site');
    if (fetchSite && fetchSite !== 'same-origin') {
      return c.json({ error: 'browser origin is not allowed', code: 'origin_denied' }, 403);
    }
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowedWebOrigins.has(origin) && !hostedSameOrigin(c, origin)) {
      return c.json({ error: 'browser origin is not allowed', code: 'origin_denied' }, 403);
    }
    if (requireJson && c.req.method === 'POST') {
      const contentType = c.req.header('content-type');
      const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
      if (mediaType !== 'application/json') {
        return c.json({ error: 'Content-Type must be application/json', code: 'bad_request' }, 400);
      }
    }
    await next();
  };
  for (const path of ['/api/ai/parse', '/api/plan', '/api/ai/plan', '/api/trips', '/api/jobs/plan']) {
    app.use(path, browserGate(true));
  }
  for (const path of ['/api/trips/:id', '/api/geocode', '/api/stations/:id', '/api/jobs/plan/:id']) {
    app.use(path, browserGate(false));
  }
  // The EFFECTIVE planning budget: the explicit bounded override when the
  // operator supplied one (validated at boot), else the server default.
  const runBudget = deps.planRunBudget ?? SERVER_RUN_BUDGET;
  const statiqRetries = deps.statiqRetries;

  const runSlot = new SingleRunSlot();
  const jobs = new PlanJobRegistry<LivePlanParams>(
    (controls, params) => params.engine === 'planner'
      ? runLivePlannerJob(deps, statiqRetries, params, controls)
      : runLiveAiPlan(deps, statiqRetries, params, controls),
    {
      maxActive: JOB_MAX_ACTIVE,
      budget: JOB_RUN_BUDGET,
      maxRetained: JOB_MAX_RETAINED,
      acquire: () => runSlot.acquire(),
    },
  );

  app.onError((err, c) => {
    if (err instanceof StatiqProvenanceError) return c.json({ error: err.message, code: 'upstream_invalid' }, 502);
    if (err instanceof StoreLockBusyError) {
      return c.json({ error: err.message, code: 'storage_busy' }, 423);
    }
    if (err instanceof PlanningError) {
      const status = PLANNING_CODE_TO_STATUS[err.code] ?? 422;
      // The fine-grained cause travels in the HTTP body too, not just the
      // audit outcome: the UI needs it to give cause-true guidance (a
      // budget-exhausted run is NOT "the API is throttling - retry now").
      // Absent for cause-less errors (no_route, infeasible).
      const coverage = validatedCoverage(err.coverage);
      return c.json(
        {
          error: err.message,
          code: err.code,
          ...(err.cause ? { cause: err.cause } : {}),
          ...(coverage ? { coverage } : {}),
        },
        status as never,
      );
    }
    if (err instanceof VehicleSelectionError) {
      return c.json({ error: err.message, code: 'bad_vehicle' }, 400);
    }
    console.error('Unhandled server error:', err instanceof Error ? err.message : err);
    return c.json({ error: 'Internal error', code: 'internal' }, 500);
  });

  app.get('/api/health', async (c) => {
    const counters = await deps.counters.load().catch(() => null);
    return c.json({
      ok: true,
      mock: deps.mock,
      chargersSeen: counters?.chargersSeen ?? null,
      counterAvailable: counters !== null,
      ai: Boolean(deps.ai),
      // Bring-your-own-key: live servers accept a per-request device key.
      aiByok: !deps.mock,
      // Hosted: no background jobs and no server-side trip storage.
      hosted: deps.hosted === true,
      aiProviders: publicProviderList(),
      // INSTANCE PROVENANCE: the launcher-generated launch id echoed back so
      // a launcher can prove this health answer came from its OWN child (a
      // random UUID per launch - sanitized, never a credential)
      launchId: deps.launchId ?? null,
      // Sanitized introspection (no secrets): the effective planning
      // envelope this server was launched with
      runBudget: {
        maxUpstreamCalls: runBudget.maxUpstreamCalls,
        deadlineMs: runBudget.deadlineMs,
        retries: statiqRetries ?? 2, // 2 = the StatiqClient default
      },
      selectiveProfile: deps.selectiveProfile ?? 'standard20',
      toolBudget: SELECTIVE_TOOL_BUDGETS[deps.selectiveProfile ?? 'standard20'],
    });
  });

  app.get('/api/vehicles', (c) => {
    // Claims are explicitly labelled; real-world range is user input only.
    return c.json({
      default: DEFAULT_HARRIER_ENTRY_ID,
      catalog: VEHICLE_CATALOG,
      note: 'claimedRangeKm values are manufacturer claims (MIDC/ARAI), not real-world range.',
    });
  });

  app.get('/api/geocode', async (c) => {
    const q = c.req.query('q');
    if (!q || q.trim().length < 2) {
      return c.json({ hits: [] });
    }
    if (deps.mock) {
      return c.json({ hits: mockGeocode(q) });
    }
    const all = await deps.geocoder.search(q.trim(), 8);
    // India-first: if any India hit exists, drop foreign ones (this is an
    // India route planner); then dedupe by place identity.
    const indian = all.filter((h) => h.country === 'India');
    const pool = indian.length > 0 ? indian : all;
    const seen = new Set<string>();
    const hits = pool.filter((h) => {
      const key = `${h.name}::${h.lat.toFixed(3)},${h.lon.toFixed(3)}::${h.state ?? ''}::${h.city ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return c.json({ hits: hits.slice(0, 6) });
  });

  app.post('/api/ai/parse', async (c) => {
    const signal = c.req.raw.signal;
    const body = await readAbortableJson(c);
    if (body.ok === false) {
      return c.json(
        { error: body.aborted ? 'Request cancelled.' : 'Invalid JSON body',
          code: body.aborted ? 'cancelled' : 'bad_request' },
        (body.aborted ? 499 : 400) as never,
      );
    }
    let request: { text: string };
    try {
      request = parseTripIntentRequest(body.value);
    } catch (err) {
      if (err instanceof TripIntentError) {
        return c.json({ error: err.message, code: err.code }, err.status);
      }
      throw err;
    }
    if (deps.mock) {
      return c.json(
        { error: 'Text parsing is unavailable in synthetic demo mode; no provider call was made.',
          code: 'mock_parse_unavailable' },
        503 as never,
      );
    }
    const parseAi = readRequestAi((name) => c.req.header(name), deps.ai);
    if (parseAi.ok === false) {
      return c.json({ error: parseAi.error, code: 'bad_ai_config' }, 400);
    }
    const parseConfig = parseAi.ai;
    if (!parseConfig) {
      return c.json(
        { error: 'AI text parsing needs an AI key: add your own key in AI settings (it stays on your device).',
          code: 'ai_disabled' },
        503 as never,
      );
    }
    const release = runSlot.acquire();
    if (!release) {
      return c.json({ error: 'Another planning run is active on this server.', code: 'run_busy' }, 503 as never);
    }
    try {
      if (signal.aborted) {
        return c.json({ error: 'Request cancelled.', code: 'cancelled' }, 499 as never);
      }
      const call: TripIntentCall = deps.aiCall
        ? (messages, callSignal) => deps.aiCall!(messages, callSignal)
        : (messages, callSignal) => chatCompletion(
          { ...parseConfig, ...(deps.aiFetch ? { fetchImpl: deps.aiFetch } : {}) }, messages, callSignal)
          .then((reply) => reply.content);
      const intent = await parseTripIntent(request.text, call, signal);
      if (signal.aborted) {
        return c.json({ error: 'Request cancelled.', code: 'cancelled' }, 499 as never);
      }
      return c.json(intent);
    } catch (err) {
      if (signal.aborted) {
        return c.json({ error: 'Request cancelled.', code: 'cancelled' }, 499 as never);
      }
      if (err instanceof TripIntentError) {
        return c.json({ error: err.message, code: err.code }, err.status);
      }
      const reason = err instanceof AiProviderError ? err.reason : 'provider';
      if (reason === 'cancelled') {
        return c.json({ error: 'Request cancelled.', code: 'cancelled' }, 499 as never);
      }
      if (reason === 'headers_timeout' || reason === 'body_timeout') {
        return c.json({ error: 'AI provider timed out; no automatic retry was made.', code: 'ai_timeout' }, 504 as never);
      }
      // Unknown adapter rejections are untrusted: never rethrow them to the
      // global handler, which would log raw provider text.
      return c.json({ error: 'AI provider is unavailable; no automatic retry was made.', code: 'ai_provider' }, 502 as never);
    } finally {
      release();
    }
  });

  app.post('/api/plan', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON body', code: 'bad_request' }, 400);
    }
    const b = body as {
      origin?: { label?: string; lat?: number; lon?: number };
      destination?: { label?: string; lat?: number; lon?: number };
      via?: unknown;
      vehicle?: VehicleSelection;
      startSocPct?: number;
      maxChargerKw?: unknown;
      reservePct?: unknown;
      targetSoc?: unknown;
      searchMode?: unknown;
    };
    const providerFailures = createProviderFailureCollector();
    const origin = coordRef(b.origin);
    const destination = coordRef(b.destination);
    if (!origin || !destination) {
      return c.json(
        { error: 'origin and destination each need label, lat and lon', code: 'bad_request' },
        400,
      );
    }

    const via = readVia(b.via);
    if (!via.ok) {
      return c.json({ error: 'via must be an array of at most 5 places with label, lat and lon', code: 'bad_request' }, 400);
    }
    const maxCharger = readMaxChargerKw(b.maxChargerKw);
    if (!maxCharger.ok) {
      return c.json({ error: 'maxChargerKw must be a finite positive number', code: 'bad_request' }, 400);
    }
    if (deps.mock && via.value.length > 0) {
      return c.json({ error: 'Synthetic demo planning supports only A-B trips; ordered stopovers require live routing.', code: 'unsupported_mock_stopovers' }, 422);
    }

    const startSoc = readStartSocPct(b.startSocPct);
    if (!startSoc.ok) {
      return c.json({ error: 'startSocPct must be a finite number', code: 'bad_request' }, 400);
    }
    const reserveTarget = readReserveTarget(b.reservePct, b.targetSoc);
    if (!reserveTarget.ok) {
      return c.json({ error: 'reservePct/targetSoc out of range or conflicting', code: 'bad_request' }, 400);
    }
    const searchMode = readSearchMode(b.searchMode);
    if (!searchMode.ok) {
      return c.json({ error: "searchMode must be 'smart' or 'thorough'", code: 'bad_request' }, 400);
    }

    // Vehicle selection (real-world range separation, never invented) -
    // resolved BEFORE the mock branch so synthetic plans echo the request
    // vehicle truthfully and validation errors behave identically in both
    // modes.
    let resolved: ResolvedVehicle;
    try {
      resolved = resolveVehicle(b.vehicle);
    } catch (err) {
      if (err instanceof VehicleSelectionError) throw err;
      throw err;
    }

    if (deps.mock) {
      const plan = mockPlan(origin, destination, resolved, startSoc.value);
      await recordPlanCounter(deps.counters, plan);
      // synthetic plans make zero upstream calls; the run audit stays honest
      completeRun(deps, 'ok', 0);
      return c.json({ plan });
    }

    const release = runSlot.acquire();
    if (!release) {
      return c.json({ error: 'Another planning run is active on this server.', code: 'run_busy' }, 503 as never);
    }
    try {
    const statiq = deps.createStatiq({ retries: statiqRetries });
    const options: PlanOptions = {
      startSocPct: startSoc.value,
      via: via.value,
      runBudget,
      searchMode: searchMode.value,
      ...(maxCharger.value === undefined ? {} : { maxChargerKw: maxCharger.value }),
      ...(reserveTarget.reservePct === undefined ? {} : { reservePct: reserveTarget.reservePct }),
      ...(reserveTarget.targetSoc === undefined ? {} : { targetSoc: reserveTarget.targetSoc }),
    };
    try {
      const plan = await planTrip(
        { router: deps.router, statiq, vehicle: resolved.config, resolvedVehicle: resolved,
          failureCollector: providerFailures },
        origin,
        destination,
        options,
      );
      // Persist only the running count of chargers seen; never station data.
      await recordPlanCounter(deps.counters, plan);
      completeRun(deps, 'ok', safeUpstreamCalls(statiq), providerFailures.snapshot());
      return c.json({ plan });
    } catch (err) {
      completeRun(deps, auditOutcomeFor(err), safeUpstreamCalls(statiq), providerFailures.snapshot());
      throw err;
    }
    } finally { release(); }
  });

  app.post('/api/ai/plan', async (c) => {
    const body = await c.req.json().catch(() => null);
    const b = body as {
      origin?: { label?: string; lat?: number; lon?: number };
      destination?: { label?: string; lat?: number; lon?: number };
      via?: unknown;
      vehicle?: VehicleSelection;
      startSocPct?: number;
      maxChargerKw?: unknown;
      reservePct?: unknown;
      targetSoc?: unknown;
      request?: string;
    } | null;
    const origin = coordRef(b?.origin);
    const destination = coordRef(b?.destination);
    if (!origin || !destination) {
      return c.json(
        { error: 'origin and destination each need label, lat and lon', code: 'bad_request' },
        400,
      );
    }

    const via = readVia(b?.via);
    if (!via.ok) {
      return c.json({ error: 'via must be an array of at most 5 places with label, lat and lon', code: 'bad_request' }, 400);
    }
    const maxCharger = readMaxChargerKw(b?.maxChargerKw);
    if (!maxCharger.ok) {
      return c.json({ error: 'maxChargerKw must be a finite positive number', code: 'bad_request' }, 400);
    }
    if (deps.mock && via.value.length > 0) {
      return c.json({ error: 'Synthetic demo planning supports only A-B trips; ordered stopovers require live routing.', code: 'unsupported_mock_stopovers' }, 422);
    }

    const startSoc = readStartSocPct(b?.startSocPct);
    if (!startSoc.ok) {
      return c.json({ error: 'startSocPct must be a finite number', code: 'bad_request' }, 400);
    }
    const reserveTarget = readReserveTarget(b?.reservePct, b?.targetSoc);
    if (!reserveTarget.ok) {
      return c.json({ error: 'reservePct/targetSoc out of range or conflicting', code: 'bad_request' }, 400);
    }

    // Vehicle selection resolves first in ALL modes (mock echoes it).
    let resolved: ResolvedVehicle;
    try {
      resolved = resolveVehicle(b?.vehicle);
    } catch (err) {
      if (err instanceof VehicleSelectionError) throw err;
      throw err;
    }

    // MOCK MODE: even an explicitly configured AI must never reach upstream.
    // Serve the same synthetic plan /api/plan would, with an honest label.
    if (deps.mock) {
      const plan = mockPlan(origin, destination, resolved, startSoc.value);
      await recordPlanCounter(deps.counters, plan);
      completeRun(deps, 'ok', 0);
      return c.json({
        plan,
        ai: {
          applied: false,
          reason: 'Synthetic plan (mock mode): AI planning is unavailable and never reaches live upstream.',
        },
      });
    }

    // AI planning is OFF unless AI_BASE_URL + AI_API_KEY + AI_MODEL are set.
    const planAi = readRequestAi((name) => c.req.header(name), deps.ai);
    if (planAi.ok === false) {
      return c.json({ error: planAi.error, code: 'bad_ai_config' }, 400);
    }
    if (!planAi.ai) {
      return c.json(
        { error: 'AI planning needs an AI key: add your own key in AI settings (it stays on your device).', code: 'ai_disabled' },
        503 as never,
      );
    }
    const customRequest =
      typeof b?.request === 'string' && b.request.trim() ? b.request.trim().slice(0, 2000) : undefined;

    const release = runSlot.acquire();
    if (!release) {
      return c.json({ error: 'Another planning run is active on this server.', code: 'run_busy' }, 503 as never);
    }
    try {
      // Same live path a long job uses; only the budget differs. The sync
      // endpoint has no external cancel signal or polling progress sink.
      const envelope = await runLiveAiPlan(
        deps,
        statiqRetries,
        {
          origin,
          destination,
          via: via.value,
          maxChargerKw: maxCharger.value,
          startSocPct: startSoc.value,
          reservePct: reserveTarget.reservePct,
          targetSoc: reserveTarget.targetSoc,
          resolved,
          customRequest,
          ai: planAi.ai,
        },
        { budget: runBudget },
      );
      return c.json(envelope);
    } finally { release(); }
  });

  // Process-local long jobs: the POST returns immediately; the run owns its
  // own budget and signal. Status/cancel never touch the provider.
  app.post('/api/jobs/plan', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON body', code: 'bad_request' }, 400);
    }
    const b = body as {
      origin?: { label?: string; lat?: number; lon?: number };
      destination?: { label?: string; lat?: number; lon?: number };
      via?: unknown;
      vehicle?: VehicleSelection;
      startSocPct?: number;
      maxChargerKw?: unknown;
      request?: string;
      reservePct?: unknown;
      targetSoc?: unknown;
      engine?: unknown;
      searchMode?: unknown;
    };
    const origin = coordRef(b.origin);
    const destination = coordRef(b.destination);
    if (!origin || !destination) {
      return c.json({ error: 'origin and destination each need label, lat and lon', code: 'bad_request' }, 400);
    }
    if (b.engine !== undefined && b.engine !== 'ai' && b.engine !== 'planner') {
      return c.json({ error: "engine must be 'ai' or 'planner'", code: 'bad_request' }, 400);
    }
    const engine: 'ai' | 'planner' = b.engine === 'planner' ? 'planner' : 'ai';
    const jobSearch = b.searchMode === undefined ? { ok: true as const, value: 'thorough' as const } : readSearchMode(b.searchMode);
    if (!jobSearch.ok) {
      return c.json({ error: "searchMode must be 'smart' or 'thorough'", code: 'bad_request' }, 400);
    }
    const via = readVia(b.via);
    if (!via.ok) {
      return c.json({ error: 'via must be an array of at most 5 places with label, lat and lon', code: 'bad_request' }, 400);
    }
    const maxCharger = readMaxChargerKw(b.maxChargerKw);
    if (!maxCharger.ok) {
      return c.json({ error: 'maxChargerKw must be a finite positive number', code: 'bad_request' }, 400);
    }
    const startSoc = readStartSocPct(b.startSocPct);
    if (!startSoc.ok) {
      return c.json({ error: 'startSocPct must be a finite number', code: 'bad_request' }, 400);
    }
    const reserveTarget = readReserveTarget(b.reservePct, b.targetSoc);
    if (!reserveTarget.ok) {
      return c.json({ error: 'reservePct/targetSoc out of range or conflicting', code: 'bad_request' }, 400);
    }
    if (deps.mock) {
      return c.json({ error: 'Long-running jobs require live planning; mock mode is synchronous.', code: 'unsupported_mock_jobs' }, 422);
    }
    if (deps.hosted) {
      return c.json({ error: 'Background jobs are unavailable on the hosted server; plans run in one request.', code: 'unsupported_hosted_jobs' }, 422);
    }
    // Rules-only jobs never touch an AI provider, so a key header is ignored.
    let jobAi: AiConfig | undefined;
    if (engine === 'ai') {
      const resolvedAi = readRequestAi((name) => c.req.header(name), deps.ai);
      if (resolvedAi.ok === false) {
        return c.json({ error: resolvedAi.error, code: 'bad_ai_config' }, 400);
      }
      if (!resolvedAi.ai) {
        return c.json({ error: 'AI planning needs an AI key: add your own key in AI settings (it stays on your device).', code: 'ai_disabled' }, 503 as never);
      }
      jobAi = resolvedAi.ai;
    }
    let resolved: ResolvedVehicle;
    try { resolved = resolveVehicle(b.vehicle); } catch (err) { throw err; }
    const customRequest =
      typeof b.request === 'string' && b.request.trim() ? b.request.trim().slice(0, 2000) : undefined;
    const started = jobs.start({
      origin, destination, via: via.value,
      maxChargerKw: maxCharger.value, startSocPct: startSoc.value,
      reservePct: reserveTarget.reservePct, targetSoc: reserveTarget.targetSoc,
      resolved, customRequest, engine, searchMode: jobSearch.value,
      ...(jobAi ? { ai: jobAi } : {}),
    });
    if (!started.ok) {
      return c.json({ error: 'The server is at its active job limit.', code: 'job_capacity' }, 503 as never);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ jobId: started.jobId, capability: started.capability, budget: JOB_RUN_BUDGET }, 202);
  });

  app.get('/api/jobs/plan/:id', (c) => {
    // Both the id and the one-time capability are required; ids alone never
    // disclose a job. Never log either value.
    const status = jobs.status(c.req.param('id'), c.req.header('x-job-capability'));
    c.header('Cache-Control', 'no-store');
    return status
      ? c.json(status)
      : c.json({ error: 'Job not found', code: 'job_not_found' }, 404);
  });

  app.delete('/api/jobs/plan/:id', (c) => {
    return jobs.cancel(c.req.param('id'), c.req.header('x-job-capability'))
      ? c.json({ cancelled: true })
      : c.json({ error: 'Job not active or not owned', code: 'job_not_active' }, 409);
  });

  // Hosted: saved trips are kept on the user's device, never server disk.
  app.use('/api/trips', async (c, next) => {
    if (deps.hosted) return c.json({ error: 'Saved trips are stored on this device for the hosted app.', code: 'unsupported_hosted_trips' }, 404);
    await next();
  });
  app.use('/api/trips/:id', async (c, next) => {
    if (deps.hosted) return c.json({ error: 'Saved trips are stored on this device for the hosted app.', code: 'unsupported_hosted_trips' }, 404);
    await next();
  });

  app.get('/api/trips', async (c) => {
    const trips = await deps.trips.list();
    return c.json({ trips });
  });

  app.get('/api/trips/:id', async (c) => {
    const trip = await deps.trips.get(c.req.param('id'));
    if (!trip) return c.json({ error: 'Trip not found', code: 'not_found' }, 404);
    return c.json({ trip });
  });

  app.post('/api/trips', async (c) => {
    const body = await c.req.json().catch(() => null);
    const plan = (body as { plan?: TripPlan; name?: string } | null)?.plan;
    if (
      !plan ||
      typeof plan !== 'object' ||
      typeof plan.id !== 'string' ||
      !plan.origin ||
      !plan.destination ||
      !Array.isArray(plan.geometry) ||
      !Array.isArray(plan.stops) ||
      !plan.totals ||
      !plan.vehicle
    ) {
      return c.json({ error: 'A live plan object is required to save a trip', code: 'bad_request' }, 400);
    }
    const via = readVia(plan.via);
    if (!via.ok) {
      return c.json({ error: 'Saved trip stopovers are malformed', code: 'bad_request' }, 400);
    }

    // sanity-check stop station refs so corrupted plans cannot be persisted
    for (const s of plan.stops) {
      if (!s || !s.station || typeof s.station !== 'object' || !Number.isInteger(s.station.stationId) || s.station.stationId <= 0) {
        return c.json({ error: 'Plan stops are malformed', code: 'bad_request' }, 400);
      }
    }
    // PROVENANCE: the live store only accepts live plans; the mock store
    // only accepts synthetic ones. Neither store ever mixes provenance.
    const expectedSource = deps.mock ? 'synthetic' : 'live';
    if (plan.source !== expectedSource) {
      return c.json(
        {
          error: deps.mock
            ? 'Only synthetic (mock) plans can be saved to the mock store'
            : 'Only live plans can be saved to the real trip store',
          code: 'wrong_provenance',
        },
        400,
      );
    }
    if (!validSavedPlanMetadata(plan)) {
      return c.json({ error: 'Saved plan metadata is malformed', code: 'bad_request' }, 400);
    }
    // Saved routes must be redrawable. Reject the whole malformed path;
    // never discard points or fabricate replacement geometry.
    if (plan.geometry.length < 2 || plan.geometry.some((point) => !coordRef(point))) {
      return c.json({ error: 'Plan geometry is malformed', code: 'bad_request' }, 400);
    }
    // Minimal saved references feed map pins and text renderers directly.
    // Validate rather than saving coordinates/labels those views cannot use.
    const name = (body as { name?: unknown }).name;
    if (
      !coordRef(plan.origin) || typeof plan.origin.label !== 'string' ||
      !coordRef(plan.destination) || typeof plan.destination.label !== 'string' ||
      plan.stops.some((stop) => !coordRef(stop.station) || typeof stop.station.name !== 'string') ||
      (name != null && typeof name !== 'string')
    ) {
      return c.json({ error: 'Saved trip coordinates or names are malformed', code: 'bad_request' }, 400);
    }
    try {
      const saved = await deps.trips.save(via.value.length > 0 ? { ...plan, via: via.value } : plan, name as string | undefined);
      return c.json({ trip: saved }, 201);
    } catch (error) {
      if (error instanceof StoreLockCleanupError && error.committed) {
        return c.json({ trip: error.result as SavedTrip, warnings: [STORE_LOCK_CLEANUP_WARNING], storage: { committed: true, lockReleased: false } }, 201);
      }
      throw error;
    }
  });

  app.delete('/api/trips/:id', async (c) => {
    let removed: boolean;
    let cleanupFailed = false;
    try {
      removed = await deps.trips.remove(c.req.param('id'));
    } catch (error) {
      if (!(error instanceof StoreLockCleanupError) || typeof error.result !== 'boolean') throw error;
      removed = error.result;
      cleanupFailed = true;
    }
    const extra = cleanupFailed ? { warnings: [STORE_LOCK_CLEANUP_WARNING], storage: { committed: removed, lockReleased: false } } : {};
    if (!removed) return c.json({ error: 'Trip not found', code: 'not_found', ...extra }, 404);
    return c.json({ ok: true, ...extra });
  });

  app.get('/api/stations/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'station id must be a positive integer', code: 'bad_request' }, 400);
    }
    if (deps.mock) {
      return c.json({ station: mockStation(id) });
    }
    // Always a FRESH client: station views must never come from a memo.
    // Per-launch retry override applies here too (client behavior); the
    // plan budget override does not (single-call revalidation has no run).
    const statiq = deps.createStatiq({ retries: statiqRetries });
    const { response, fetchedAt } = await statiq.detailsWithMeta(id);
    // Never revalidate one station with another station's plug data.
    // An invalid upstream reply is unavailable evidence, not a successful
    // refresh or proof that the requested station does not exist.
    if (!hasFreshProvenance(response) || !response || response.ok !== true ||
        (response.station && (response.station.stationId !== id ||
          !Array.isArray(response.station.chargers) ||
          response.station.chargers.some((charger) => !charger || !Array.isArray(charger.connectors))))) {
      return c.json({ error: 'Station details could not be verified. Please retry.', code: 'upstream_invalid' }, 502);
    }
    if (!response.station) {
      return c.json({ error: 'Station not found', code: 'not_found' }, 404);
    }
    return c.json({
      station: {
        ...liveStationView(response.station),
        fetchedAt: fetchedAt.toISOString(),
      },
    });
  });

  return app;
}

const MAX_PARSE_BODY_BYTES = 16 * 1024;

async function readAbortableJson(c: Context):
  Promise<{ ok: true; value: unknown } | { ok: false; aborted: boolean }> {
  const signal = c.req.raw.signal;
  if (signal.aborted) return { ok: false, aborted: true };
  const reader = c.req.raw.body?.getReader();
  if (!reader) {
    try {
      return { ok: true, value: JSON.parse(await c.req.text()) };
    } catch {
      return { ok: false, aborted: false };
    }
  }
  const cleanup = new AbortController();
  const aborted = signal.aborted
    ? Promise.resolve({ aborted: true as const })
    : once(signal, 'abort', { signal: cleanup.signal })
      .then(() => ({ aborted: true as const }), () => ({ listenerRemoved: true as const }));
  let cancellationWon: boolean = signal.aborted;
  const cancelWithoutWaiting = (): void => {
    try {
      void reader.cancel().catch(() => {});
    } catch {
      // Underlying cancel is untrusted; request cancellation must not wait.
    }
  };
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const result = await Promise.race([reader.read(), aborted]);
      if ('aborted' in result) {
        cancellationWon = true;
        cancelWithoutWaiting();
        return { ok: false, aborted: true };
      }
      if ('listenerRemoved' in result) continue;
      if (result.done) break;
      size += result.value.byteLength;
      if (size > MAX_PARSE_BODY_BYTES) {
        cancelWithoutWaiting();
        return { ok: false, aborted: false };
      }
      chunks.push(result.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, aborted: cancellationWon || signal.aborted };
  } finally {
    cleanup.abort();
    try {
      reader.releaseLock();
    } catch {
      // A cancelled or errored stream may already have released its lock.
    }
  }
}

function coordRef(v: unknown): { label: string; lat: number; lon: number } | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { label?: unknown; lat?: unknown; lon?: unknown };
  if (
    typeof o.lat === 'number' &&
    Number.isFinite(o.lat) &&
    o.lat >= -90 && o.lat <= 90 &&
    typeof o.lon === 'number' &&
    Number.isFinite(o.lon) &&
    o.lon >= -180 && o.lon <= 180
  ) {
    return {
      label: typeof o.label === 'string' && o.label.trim() ? o.label.trim() : `${o.lat.toFixed(4)}, ${o.lon.toFixed(4)}`,
      lat: o.lat,
      lon: o.lon,
    };
  }
  return null;
}

function readVia(value: unknown): { ok: true; value: PlaceRef[] } | { ok: false } {
  if (value === undefined) return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length > 5 || Object.keys(value).length !== value.length) return { ok: false };
  const places: PlaceRef[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) return { ok: false };
    const place = raw as { label?: unknown };
    if (typeof place.label !== 'string' || !place.label.trim()) return { ok: false };
    const coord = coordRef(place);
    if (!coord) return { ok: false };
    places.push({ label: place.label.trim(), lat: coord.lat, lon: coord.lon });
  }
  return { ok: true, value: places };
}

type SearchModeRead = { ok: true; value: PlanSearchMode } | { ok: false };

/** Absent = smart (bounded, fast); explicit 'thorough' checks every candidate. */
function readSearchMode(v: unknown): SearchModeRead {
  if (v === undefined) return { ok: true, value: 'smart' };
  return v === 'smart' || v === 'thorough' ? { ok: true, value: v } : { ok: false };
}

type MaxChargerRead = { ok: true; value: number | undefined } | { ok: false };

function readMaxChargerKw(v: unknown): MaxChargerRead {
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return { ok: false };
  return { ok: true, value: v };
}

type StartSocRead = { ok: true; value: number | undefined } | { ok: false };

function readStartSocPct(v: unknown): StartSocRead {
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false };
  return { ok: true, value: clampSoc(v) };
}

function clampSoc(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.min(100, Math.max(5, v));
}

type ReserveTargetRead =
  | { ok: true; reservePct: number | undefined; targetSoc: number | undefined }
  | { ok: false };
function readReserveTarget(reserve: unknown, target: unknown): ReserveTargetRead {
  const bounded = (value: unknown, min: number, max: number): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error('out of range');
    }
    return value;
  };
  try {
    const reservePct = bounded(reserve, 0, 49);
    const targetSoc = bounded(target, 15, 100);
    if (targetSoc !== undefined && targetSoc < (reservePct ?? 0) + 5) throw new Error('conflict');
    return { ok: true, reservePct, targetSoc };
  } catch {
    return { ok: false };
  }
}
/**
 * Minimal live station payload for revalidation views (rating, plugs,
 * tariff, reliability: null, fetchedAt). Plug health is derived per rules.
 */
function liveStationView(station: import('@indeev/core').StatiqStationDetail) {
  const s = station;
  const summary = summarizeCcs2(s);
  return {
    stationId: s.stationId,
    name: s.name,
    lat: s.lat,
    lon: s.lon,
    address: s.address,
    city: s.city,
    hours: s.hours,
    openText: s.openText,
    rating: s.rating ?? null,
    reviewCount: s.reviewCount ?? null,
    reliability: null, // no verified reliability score exists
    ccs2: summary,
    chargers: s.chargers?.map((ch) => ({
      chargerId: ch.chargerId,
      name: ch.name,
      type: ch.type,
      kw: ch.kw,
      pricePerKwh: ch.pricePerKwh ?? null,
      lastUsedOn: ch.lastUsedOn ?? null,
      connectors: ch.connectors?.map((p) => ({
        connectorId: p.connectorId,
        type: p.type,
        status: p.status,
        available: p.available,
        note: p.note,
      })),
    })),
    amenities: s.amenities ?? [],
    stationUrl: s.stationUrl,
    navUrl: s.navUrl,
  };
}

// ---------------------------------------------------------------------------
// Mock mode: synthetic data for repeatable UI work (zero live calls).
// ---------------------------------------------------------------------------

function mockGeocode(q: string) {
  const places = [
    { name: 'Delhi', label: 'Delhi, India', lat: 28.6139, lon: 77.209, city: 'Delhi', state: 'Delhi', country: 'India' },
    { name: 'Jaipur', label: 'Jaipur, Rajasthan, India', lat: 26.9124, lon: 75.7873, city: 'Jaipur', state: 'Rajasthan', country: 'India' },
    { name: 'Mumbai', label: 'Mumbai, Maharashtra, India', lat: 19.076, lon: 72.8777, city: 'Mumbai', state: 'Maharashtra', country: 'India' },
    { name: 'Pune', label: 'Pune, Maharashtra, India', lat: 18.5204, lon: 73.8567, city: 'Pune', state: 'Maharashtra', country: 'India' },
    { name: 'Agra', label: 'Agra, Uttar Pradesh, India', lat: 27.1767, lon: 78.0081, city: 'Agra', state: 'Uttar Pradesh', country: 'India' },
    { name: 'Prayagraj', label: 'Prayagraj, Uttar Pradesh, India', lat: 25.4381, lon: 81.8338, city: 'Prayagraj', state: 'Uttar Pradesh', country: 'India' },
    { name: 'Bengaluru', label: 'Bengaluru, Karnataka, India', lat: 12.9716, lon: 77.5946, city: 'Bengaluru', state: 'Karnataka', country: 'India' },
    { name: 'Mysuru', label: 'Mysuru, Karnataka, India', lat: 12.2958, lon: 76.6394, city: 'Mysuru', state: 'Karnataka', country: 'India' },
    { name: 'Chennai', label: 'Chennai, Tamil Nadu, India', lat: 13.0827, lon: 80.2707, city: 'Chennai', state: 'Tamil Nadu', country: 'India' },
    { name: 'Puducherry', label: 'Puducherry, India', lat: 11.9416, lon: 79.8083, city: 'Puducherry', state: 'Puducherry', country: 'India' },
    { name: 'Coimbatore', label: 'Coimbatore, Tamil Nadu, India', lat: 11.0168, lon: 76.9558, city: 'Coimbatore', state: 'Tamil Nadu', country: 'India' },
    { name: 'Ahmedabad', label: 'Ahmedabad, Gujarat, India', lat: 23.0225, lon: 72.5714, city: 'Ahmedabad', state: 'Gujarat', country: 'India' },
    { name: 'Vadodara', label: 'Vadodara, Gujarat, India', lat: 22.3072, lon: 73.1812, city: 'Vadodara', state: 'Gujarat', country: 'India' },
    { name: 'Surat', label: 'Surat, Gujarat, India', lat: 21.1702, lon: 72.8311, city: 'Surat', state: 'Gujarat', country: 'India' },
    { name: 'Hyderabad', label: 'Hyderabad, Telangana, India', lat: 17.385, lon: 78.4867, city: 'Hyderabad', state: 'Telangana', country: 'India' },
    { name: 'Nagpur', label: 'Nagpur, Maharashtra, India', lat: 21.1458, lon: 79.0882, city: 'Nagpur', state: 'Maharashtra', country: 'India' },
    { name: 'Indore', label: 'Indore, Madhya Pradesh, India', lat: 22.7196, lon: 75.8577, city: 'Indore', state: 'Madhya Pradesh', country: 'India' },
    { name: 'Bhopal', label: 'Bhopal, Madhya Pradesh, India', lat: 23.2599, lon: 77.4126, city: 'Bhopal', state: 'Madhya Pradesh', country: 'India' },
    { name: 'Lucknow', label: 'Lucknow, Uttar Pradesh, India', lat: 26.8467, lon: 80.9462, city: 'Lucknow', state: 'Uttar Pradesh', country: 'India' },
    { name: 'Varanasi', label: 'Varanasi, Uttar Pradesh, India', lat: 25.3176, lon: 82.9739, city: 'Varanasi', state: 'Uttar Pradesh', country: 'India' },
    { name: 'Udaipur', label: 'Udaipur, Rajasthan, India', lat: 24.5854, lon: 73.7125, city: 'Udaipur', state: 'Rajasthan', country: 'India' },
    { name: 'Jodhpur', label: 'Jodhpur, Rajasthan, India', lat: 26.2389, lon: 73.0243, city: 'Jodhpur', state: 'Rajasthan', country: 'India' },
    { name: 'Kolkata', label: 'Kolkata, West Bengal, India', lat: 22.5726, lon: 88.3639, city: 'Kolkata', state: 'West Bengal', country: 'India' },
    { name: 'Chandigarh', label: 'Chandigarh, India', lat: 30.7333, lon: 76.7794, city: 'Chandigarh', state: 'Chandigarh', country: 'India' },
    { name: 'Amritsar', label: 'Amritsar, Punjab, India', lat: 31.634, lon: 74.8723, city: 'Amritsar', state: 'Punjab', country: 'India' },
    { name: 'Dehradun', label: 'Dehradun, Uttarakhand, India', lat: 30.3165, lon: 78.0322, city: 'Dehradun', state: 'Uttarakhand', country: 'India' },
    { name: 'Shimla', label: 'Shimla, Himachal Pradesh, India', lat: 31.1048, lon: 77.1734, city: 'Shimla', state: 'Himachal Pradesh', country: 'India' },
    { name: 'Kochi', label: 'Kochi, Kerala, India', lat: 9.9312, lon: 76.2673, city: 'Kochi', state: 'Kerala', country: 'India' },
    { name: 'Visakhapatnam', label: 'Visakhapatnam, Andhra Pradesh, India', lat: 17.6868, lon: 83.2185, city: 'Visakhapatnam', state: 'Andhra Pradesh', country: 'India' },
    { name: 'Patna', label: 'Patna, Bihar, India', lat: 25.5941, lon: 85.1376, city: 'Patna', state: 'Bihar', country: 'India' },
    { name: 'Guwahati', label: 'Guwahati, Assam, India', lat: 26.1445, lon: 91.7362, city: 'Guwahati', state: 'Assam', country: 'India' },
  ];
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  // Prefix match on the town name or on any word of the label. A plain
  // substring match made "Agra" resolve to Prayagraj - a geocoder must never
  // hand back a different city from the one typed.
  return places.filter((p) =>
    p.name.toLowerCase().startsWith(needle) ||
    p.label.toLowerCase().split(/[\s,]+/).some((word) => word.startsWith(needle)),
  );
}

// Mock planning derives its numbers from the endpoints it was given: the
// straight line between them, scaled by a road factor, then one mock stop
// roughly every MOCK_STOP_SPACING_KM. The shape stays the same (a stop with an
// arrival and departure charge, a tariff and a charge time) but the distance,
// the legs, the stop count and the arrival charge follow the route the user
// actually typed, so a demo can never answer a different journey.
const MOCK_ROAD_FACTOR = 1.25;
const MOCK_STOP_SPACING_KM = 190;
const MOCK_AVG_SPEED_KMH = 55;
const MOCK_CHARGE_KW = 55;
const MOCK_MAX_STOPS = 6;
const MOCK_FALLBACK_DISTANCE_KM = 415.2;

function mockStraightLineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function mockRound1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Road distance for a mock route, or null when the endpoints cannot give one. */
function mockRouteDistanceKm(
  origin: { lat: number; lon: number },
  destination: { lat: number; lon: number },
): number | null {
  const coords = [origin.lat, origin.lon, destination.lat, destination.lon];
  if (!coords.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const straight = mockStraightLineKm(origin, destination);
  if (!Number.isFinite(straight) || straight <= 0.5) return null;
  return mockRound1(straight * MOCK_ROAD_FACTOR);
}

function mockPlan(
  origin: { label: string; lat: number; lon: number },
  destination: { label: string; lat: number; lon: number },
  resolved: ResolvedVehicle,
  startSocPct?: number,
): TripPlan {
  const now = new Date().toISOString();
  const derived = mockRouteDistanceKm(origin, destination);
  const warnings: string[] = [];
  if (derived === null) {
    warnings.push(
      'Mock route distance could not be derived from these endpoints (missing, invalid or identical coordinates), so this plan shows the fixed demo route.',
    );
  }
  const distanceKm = derived ?? MOCK_FALLBACK_DISTANCE_KM;
  const stopCount = derived === null
    ? 2
    : Math.min(MOCK_MAX_STOPS, Math.max(1, Math.round(distanceKm / MOCK_STOP_SPACING_KM)));

  const batteryKwh = resolved.batteryKwh > 0 ? resolved.batteryKwh : 75;
  const rangeKm = resolved.realWorldRangeKm && resolved.realWorldRangeKm > 0
    ? resolved.realWorldRangeKm
    : resolved.claimedRangeKm && resolved.claimedRangeKm > 0 ? resolved.claimedRangeKm : 400;
  const socPerKm = 100 / rangeKm;
  const legKm = distanceKm / (stopCount + 1);
  const templates = [
    { stationId: 9101, name: 'Statiq Highway Plaza', tariff: 22, detourKm: 0.4 },
    { stationId: 9102, name: 'Tata Power Charge Zone', tariff: 21.5, detourKm: 1.1 },
  ];

  const stops: Array<Record<string, unknown>> = [];
  let soc = Math.min(100, Math.max(0, startSocPct ?? 100));
  let chainageKm = 0;
  let clockMin = 0;
  let chargeTimeMinTotal = 0;
  let chargeKwhTotal = 0;
  let priceTotal = 0;

  for (let i = 0; i < stopCount; i += 1) {
    const template = templates[i % templates.length]!;
    chainageKm = mockRound1(legKm * (i + 1));
    clockMin += (legKm / MOCK_AVG_SPEED_KMH) * 60;
    const arriveSocPct = Math.max(2, Math.round(soc - legKm * socPerKm));
    const leaveSocPct = Math.min(95, arriveSocPct + Math.max(10, Math.round(40 - arriveSocPct * 0.2)));
    const chargeKwh = mockRound1(((leaveSocPct - arriveSocPct) / 100) * batteryKwh);
    const chargeTimeMin = Math.max(1, Math.round((chargeKwh / MOCK_CHARGE_KW) * 60));
    const estPriceInr = Math.round(chargeKwh * template.tariff);
    const arrivalEtaMin = Math.round(clockMin);
    clockMin += chargeTimeMin;

    // Keep the mock station on the line it belongs to, so the map pins sit on
    // the route the plan is describing.
    const view = mockStationView(template.stationId, template.name, chainageKm);
    const fraction = distanceKm > 0 ? chainageKm / distanceKm : 0;
    view.lat = origin.lat + (destination.lat - origin.lat) * fraction;
    view.lon = origin.lon + (destination.lon - origin.lon) * fraction;

    stops.push({
      station: view,
      chainageKm,
      legKm: mockRound1(legKm),
      detourKm: template.detourKm,
      arriveSocPct,
      leaveSocPct,
      chargeKwh,
      pricePerKwh: template.tariff,
      estPriceInr,
      chargeTimeMin,
      arrivalEtaMin,
      departureEtaMin: arrivalEtaMin + chargeTimeMin,
    });

    soc = leaveSocPct;
    chargeTimeMinTotal += chargeTimeMin;
    chargeKwhTotal += chargeKwh;
    priceTotal += estPriceInr;
  }

  const finalLegKm = mockRound1(distanceKm - chainageKm);
  clockMin += (finalLegKm / MOCK_AVG_SPEED_KMH) * 60;
  const finalSocPct = Math.max(1, Math.round(soc - finalLegKm * socPerKm));
  const driveTimeMin = Math.round((distanceKm / MOCK_AVG_SPEED_KMH) * 60);

  return {
    id: `mock-${Date.now()}`,
    createdAt: now,
    origin,
    destination,
    vehicle: {
      label: resolved.label,
      catalogId: resolved.catalogId,
      batteryKwh: resolved.batteryKwh,
      claimedRangeKm: resolved.claimedRangeKm,
      realWorldRangeKm: resolved.realWorldRangeKm,
    },
    ...(startSocPct !== undefined ? { startSocPct } : {}),
    status: 'ok',
    source: 'synthetic',
    routeDistanceKm: distanceKm,
    routeDurationMin: driveTimeMin,
    geometry: [
      { lat: origin.lat, lon: origin.lon },
      { lat: (origin.lat + destination.lat) / 2, lon: (origin.lon + destination.lon) / 2 },
      { lat: destination.lat, lon: destination.lon },
    ],
    stops: stops as unknown as TripPlan['stops'],
    totals: {
      distanceKm,
      driveTimeMin,
      chargeTimeMin: chargeTimeMinTotal,
      totalTimeMin: driveTimeMin + chargeTimeMinTotal,
      chargeKwh: mockRound1(chargeKwhTotal),
      estPriceInr: priceTotal,
      finalSocPct,
    },
    stationsSeen: Math.max(3, Math.round(distanceKm / 8.65)),
    warnings,
  } as TripPlan;
}
function mockStationView(stationId: number, name: string, chainageKm: number) {
  // positions along the straight mock route for map rendering
  return {
    stationId,
    name,
    brand: name.toLowerCase().includes('tata') ? 'tata' : 'statiq',
    lat: 27.7 + chainageKm * 0.001,
    lon: 76.6 + chainageKm * 0.001,
    address: 'Highway side, NH 48',
    city: 'Kotputli',
    hours: '00:00 To 23:59',
    openText: 'Open Now',
    rating: 4.3,
    reviewCount: 128,
    reliability: null,
    fetchedAt: new Date().toISOString(),
    synthetic: true,
    amenities: ['Cafe', 'Restroom'],
    stationUrl: null,
    navUrl: null,
    chargers: [
      {
        chargerId: stationId * 10,
        name: `${name} DC 60`,
        type: 'DC',
        kw: 60,
        pricePerKwh: 22,
        lastUsedOn: '18/11/2026',
        plugs: [
          { connectorId: stationId * 100 + 1, type: 'CCS-2', health: 'working-free', planningHealth: 'working-free', contradiction: false },
          { connectorId: stationId * 100 + 2, type: 'CCS-2', health: 'working-occupied', planningHealth: 'working-occupied', contradiction: false },
        ],
      },
    ],
  };
}

function mockStation(id: number) {
  return {
    ...mockStationView(id, 'Statiq Mock Point', 120),
    ccs2: { total: 2, usable: 2, free: 1, occupied: 1, uncertain: 0, faulted: 0, offline: 0, faultNoted: 0, maxKw: 60, pricePerKwh: 22, hasContradiction: false, isUsable: true },
  };
}
