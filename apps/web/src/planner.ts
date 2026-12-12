/**
 * Planner compose card: route fields with a connected A→B motif, vehicle
 * selection (claimed vs user real-world range strictly separated), start
 * charge stepper, and the plan action with honest error states.
 * Night Drive markup; all validation logic unchanged.
 */
import * as maplibregl from 'maplibre-gl';
import type { GeocodeHit, VehicleCatalogEntry } from '@indeev/core';
import { api, ApiError, type PlanRequest, type AiPlanRequest, type PlanJobStart, type PlanJobStatus } from './api.js';
import type { TripPlan } from '@indeev/core';
import { clearTrip, drawTrip } from './map.js';
import { stationDirectionsUrl } from './safe-url.js';
import { renderPlanPanel } from './plan-panel.js';
import { toast } from './toast.js';
import { formatElapsedMs, planFailureGuidance, type PlanFailureGuidance } from './plan-errors.js';
import { SubmitGate } from './submit-gate.js';
import { GeocodeSession } from './geocode-session.js';
import { savedRouteDraftReady, type SavedRouteDraft } from './saved-route.js';
import { renderVehiclePhoto } from './vehicle-photo.js';
import type { DecisionConstraints } from './decision-explanation.js';
import { aiSettingsMarkup, wireAiSettings } from './ai-settings.js';
import { closeStopSheet, stopDetailsMapOptions, wireStopDetailButtons, type StopDetailsTrip } from './stop-details.js';

export interface PlannerController {
  /** Copy a saved route into the composer for manual review; no network calls. */
  loadSavedRoute: (draft: SavedRouteDraft) => boolean;
}

interface PlaceInput {
  hit: GeocodeHit | null;
}

/** Start-charge stepper state (single source of truth for this card). */
const MIN_SOC = 10;
const MAX_SOC = 100;
const SOC_STEP = 5;

export function renderPlanner(root: HTMLElement, map: maplibregl.Map): PlannerController {
  root.innerHTML = '';

  const section = document.createElement('section');
  section.className = 'planner';
  root.appendChild(section);

  // Mobile sheet affordances: grab handle (decorative) + dismiss control.
  // The visible sheet must NOT inherit aria-hidden: the handle alone is
  // decorative; the dismiss button stays in the accessibility tree.
  const sheetHeader = el(`
    <div class="sheet-header">
      <span class="sheet-handle" aria-hidden="true"></span>
    </div>
  `);
  section.appendChild(sheetHeader);
  const dismiss = el(`<button type="button" class="btn btn-ghost btn-compact sheet-dismiss" data-variant="outline" data-size="sm" aria-label="Hide trip planner">▾</button>`);
  sheetHeader.appendChild(dismiss);
  dismiss.addEventListener('click', () => {
    root.classList.remove('open');
    const fab = document.getElementById('sheet-open');
    if (fab) {
      fab.classList.remove('hidden');
      fab.setAttribute('aria-expanded', 'false');
      // Return focus to the control that owns the sheet state.
      fab.focus();
    }
  });

  const origin: PlaceInput = { hit: null };
  const destination: PlaceInput = { hit: null };

  const form = el(`<form class="planner-form" autocomplete="off" novalidate></form>`) as HTMLFormElement;
  section.appendChild(form);

  const savedReview = el(`<div class="saved-route-review hidden" role="status" aria-live="polite"></div>`);
  section.insertBefore(savedReview, form);

  // "Change route" lives with the answer, not with the question: it takes
  // the sheet back to the two search fields without clearing the plan.
  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest('[data-edit-route]')) return;
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    window.setTimeout(() => {
      originField.wrap.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    }, reduced ? 0 : 360);
  });

  // ---- brand header: the product identity lives in the card ----
  const head = el(`
    <div class="planner-head">
      <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 16 26" fill="none"><path d="M8 11v4" stroke="currentColor" stroke-width="3"/><rect x="3.5" y="2" width="9" height="9" fill="currentColor"/><rect class="cap" x="3.5" y="15" width="9" height="9" fill="currentColor"/></svg></span>
      <span class="brand-name">IndEV</span>
      <span class="brand-tag">charging routes · India</span>
    </div>
  `);
  form.appendChild(head);

  const intro = el(`<p class="planner-intro">The quickest charger-to-charger route, planned around your real range.</p>`);
  form.appendChild(intro);

  const originField = makeSearchField('From', 'Start city, e.g. Delhi', 'origin', (hit) => {
    origin.hit = hit;
  });
  const destField = makeSearchField('To', 'Destination, e.g. Jaipur', 'destination', (hit) => {
    destination.hit = hit;
  });

  const routeFields = el(`<div class="route-fields"></div>`);
  routeFields.append(originField.wrap);
  const swap = el(`<button type="button" class="planner-swap" aria-label="Swap origin and destination"><span aria-hidden="true"><svg viewBox="0 0 16 16" fill="none"><path d="M5 2v11M2.4 4.6 5 2l2.6 2.6M11 14V3M8.4 11.4 11 14l2.6-2.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span></button>`) as HTMLButtonElement;
  routeFields.appendChild(swap);
  routeFields.appendChild(destField.wrap);
  form.appendChild(routeFields);

  // One tap for a common corridor. Both names are resolved through the same
  // geocoder as typed text: a chip never invents coordinates.
  // Curated short trips carry their own coordinates. They fill both fields
  // instantly and never depend on a live geocoder being reachable.
  const quickRoutes: Array<{ from: GeocodeHit; to: GeocodeHit }> = [
    {
      from: { name: 'Delhi', label: 'Delhi, India', lat: 28.6139, lon: 77.209, city: 'Delhi', state: 'Delhi', country: 'India' },
      to: { name: 'Jaipur', label: 'Jaipur, Rajasthan, India', lat: 26.9124, lon: 75.7873, city: 'Jaipur', state: 'Rajasthan', country: 'India' },
    },
    {
      from: { name: 'Mumbai', label: 'Mumbai, Maharashtra, India', lat: 19.076, lon: 72.8777, city: 'Mumbai', state: 'Maharashtra', country: 'India' },
      to: { name: 'Pune', label: 'Pune, Maharashtra, India', lat: 18.5204, lon: 73.8567, city: 'Pune', state: 'Maharashtra', country: 'India' },
    },
    {
      from: { name: 'Bengaluru', label: 'Bengaluru, Karnataka, India', lat: 12.9716, lon: 77.5946, city: 'Bengaluru', state: 'Karnataka', country: 'India' },
      to: { name: 'Mysuru', label: 'Mysuru, Karnataka, India', lat: 12.2958, lon: 76.6394, city: 'Mysuru', state: 'Karnataka', country: 'India' },
    },
    {
      from: { name: 'Chennai', label: 'Chennai, Tamil Nadu, India', lat: 13.0827, lon: 80.2707, city: 'Chennai', state: 'Tamil Nadu', country: 'India' },
      to: { name: 'Puducherry', label: 'Puducherry, India', lat: 11.9416, lon: 79.8083, city: 'Puducherry', state: 'Puducherry', country: 'India' },
    },
    {
      from: { name: 'Delhi', label: 'Delhi, India', lat: 28.6139, lon: 77.209, city: 'Delhi', state: 'Delhi', country: 'India' },
      to: { name: 'Agra', label: 'Agra, Uttar Pradesh, India', lat: 27.1767, lon: 78.0081, city: 'Agra', state: 'Uttar Pradesh', country: 'India' },
    },
    {
      from: { name: 'Ahmedabad', label: 'Ahmedabad, Gujarat, India', lat: 23.0225, lon: 72.5714, city: 'Ahmedabad', state: 'Gujarat', country: 'India' },
      to: { name: 'Vadodara', label: 'Vadodara, Gujarat, India', lat: 22.3072, lon: 73.1812, city: 'Vadodara', state: 'Gujarat', country: 'India' },
    },
  ];
  const shortTrips = el(`
    <div class="quick-routes">
      <span class="qr-label">Short trips</span>
      <div class="qr-row">
        ${quickRoutes.map((route, i) => `<button type="button" class="qr-chip" style="--qi:${i}" data-route="${i}" aria-label="Use ${route.from.name} to ${route.to.name}">${route.from.name} <span aria-hidden="true">→</span> ${route.to.name}</button>`).join('')}
      </div>
    </div>
  `);
  form.appendChild(shortTrips);
  shortTrips.addEventListener('click', (event) => {
    const chip = (event.target as Element | null)?.closest<HTMLButtonElement>('.qr-chip');
    if (!chip) return;
    const route = quickRoutes[Number(chip.dataset.route)];
    if (!route) return;
    originField.setHit(route.from);
    destField.setHit(route.to);
  });

  swap.addEventListener('click', () => {
    originField.invalidateSuggestions();
    destField.invalidateSuggestions();
    const tmp = origin.hit;
    origin.hit = destination.hit;
    destination.hit = tmp;
    originField.input.value = origin.hit?.label ?? '';
    destField.input.value = destination.hit?.label ?? '';
    originField.syncPicked(origin.hit != null);
    destField.syncPicked(destination.hit != null);
    originField.syncClear();
    destField.syncClear();
  });

  const errorBox = el(`<div class="error-box hidden" role="alert"></div>`);
  hideError(errorBox);

  // Health-check failure does not establish that all server endpoints are offline.
  const offline = el(`
    <div class="server-offline hidden" role="status">
      <span aria-hidden="true">●</span>
      <span>Server status unavailable — the health check failed. Planning may still work.</span>
    </div>
  `);

  // Mode provenance: the pending label must reflect the server mode from
  // /api/health - never assume live.
  let serverIsMock: boolean | null = null;
  // Hosted (serverless) servers have no background jobs: every run is one request.
  let serverHosted = false;
  void api
    .health()
    .then((h) => {
      serverIsMock = h.mock;
      serverHosted = h.hosted === true;
      offline.classList.add('hidden');
      aiSettings.applyHealth(h);
      aiServerKey = h.ai === true;
      if (h.ai || h.aiByok) {
        aiBox.classList.remove('hidden');
      }
      // Thorough search needs a live corridor; synthetic mode has nothing to check.
      thoroughButton.classList.toggle('hidden', h.mock);
    })
    .catch(() => {
      offline.classList.remove('hidden');
    });

  // clearing stale validation: picking a suggestion (or typing anew) resolves
  // the "pick both places" error immediately, not only on the next submit
  for (const field of [originField, destField]) {
    field.input.addEventListener('picked', () => hideError(errorBox));
    field.input.addEventListener('input', () => hideError(errorBox));
  }

  // vehicle selector
  const vehicleWrap = el(`<div class="field-row vehicle-row"></div>`);
  const vehicleRow = el(`<div class="vehicle"></div>`);
  vehicleWrap.appendChild(vehicleRow);
  form.appendChild(vehicleWrap);

  let catalog: VehicleCatalogEntry[] = [];
  let defaultVehicle = 'tata-harrier-ev-75';
  let catalogState: 'loading' | 'ready' | 'unavailable' = 'loading';
  let pendingSavedVehicle: SavedRouteDraft['vehicle'] | null = null;
  // Show the picker immediately with a loading option; the fetch rebuilds it
  // with the real catalog. An empty row read as a broken form field.
  buildVehicleSelect(vehicleRow, [], defaultVehicle, true);
  const addVehicleFallbackNote = (draft: SavedRouteDraft['vehicle'], reason: string): void => {
    const note = document.createElement('li');
    note.textContent = `${reason} Saved vehicle “${draft.label || 'unknown label'}” uses the custom inputs with its stored battery and real-world range; do not infer either from a claim.`;
    savedReview.querySelector('ul')?.appendChild(note);
  };
  const restoreVehicleDraft = (draft: SavedRouteDraft['vehicle']): void => {
    if (catalogState === 'loading') {
      // The catalog response owns vehicleRow until it settles; reapply after it.
      pendingSavedVehicle = draft;
      return;
    }
    const selector = vehicleRow.querySelector<HTMLSelectElement>('select[data-vehicle]');
    if (!selector) return;

    const catalogMatch = catalogState === 'ready' && draft.catalogId != null
      ? catalog.find((entry) => entry.id === draft.catalogId)
      : undefined;
    const batteryMatchesCatalog = catalogMatch != null
      && catalogMatch.batteryKwh === draft.batteryKwh;
    const useCatalog = catalogMatch != null && batteryMatchesCatalog
      && catalogMatch.id !== defaultVehicle && draft.realWorldRangeKm != null;
    selector.value = useCatalog ? catalogMatch!.id : 'custom';
    selector.dispatchEvent(new Event('change'));

    if (useCatalog) {
      const range = vehicleRow.querySelector<HTMLInputElement>('input[data-real-world]');
      if (range) range.value = String(draft.realWorldRangeKm);
      return;
    }

    const battery = vehicleRow.querySelector<HTMLInputElement>('input[data-custom-kwh]');
    const range = vehicleRow.querySelector<HTMLInputElement>('input[data-real-world]');
    // Leave an unknown battery blank; never infer it from a stale/default catalog entry.
    if (battery && draft.batteryKwh != null) battery.value = String(draft.batteryKwh);
    if (range && draft.realWorldRangeKm != null) range.value = String(draft.realWorldRangeKm);
    const reason = catalogState === 'unavailable'
      ? 'Vehicle catalog could not be loaded.'
      : catalogMatch == null
        ? 'The saved catalog ID is not in the current catalog.'
        : !batteryMatchesCatalog
          ? 'The saved battery does not match the current catalog entry.'
          : 'The saved vehicle is the default catalog entry and needs its own range review.';
    addVehicleFallbackNote(draft, reason);
  };
  void api.vehicles().then((res) => {
    catalog = res.catalog;
    defaultVehicle = res.default;
    catalogState = 'ready';
    buildVehicleSelect(vehicleRow, catalog, defaultVehicle);
    const pending = pendingSavedVehicle;
    pendingSavedVehicle = null;
    if (pending) restoreVehicleDraft(pending);
  }).catch(() => {
    catalogState = 'unavailable';
    buildVehicleSelect(vehicleRow, [], defaultVehicle);
    const note = el('<p class="hint warn-hint">Vehicle catalog unavailable — only the custom vehicle inputs can be used.</p>');
    vehicleRow.appendChild(note);
    const pending = pendingSavedVehicle;
    pendingSavedVehicle = null;
    if (pending) restoreVehicleDraft(pending);
  });

  // ---- start charge stepper ----
  let startSoc = 100;
  const socRow = el(`
    <div class="field-row soc-row">
      <label id="soc-label">Current charge</label>
      <div class="stepper" role="group" aria-labelledby="soc-label">
        <button type="button" class="stepper-btn" data-step="-5" aria-label="Decrease charge">−</button>
        <span class="stepper-value" aria-live="polite">100%</span>
        <button type="button" class="stepper-btn" data-step="5" aria-label="Increase charge">＋</button>
      </div>
      <div class="soc-gauge" aria-hidden="true">${'<span class="soc-cell"></span>'.repeat(10)}</div>
    </div>
  `);
  form.appendChild(socRow);
  const socValue = socRow.querySelector('.stepper-value') as HTMLElement;
  const socGauge = socRow.querySelector<HTMLElement>('.soc-gauge');
  const renderSoc = (): void => {
    socValue.textContent = `${startSoc}%`;
    // Ten battery cells: each is 10%, a trailing 5% lights half a cell.
    socGauge?.querySelectorAll<HTMLElement>('.soc-cell').forEach((cell, i) => {
      const level = startSoc - i * 10;
      const wasOn = cell.classList.contains('on');
      cell.classList.toggle('on', level >= 10);
      cell.classList.toggle('half', level > 0 && level < 10);
      if (!wasOn && level >= 10) {
        cell.classList.remove('bump');
        void cell.offsetWidth;
        cell.classList.add('bump');
      }
    });
    if (socGauge) socGauge.dataset.tone = startSoc >= 45 ? 'high' : startSoc >= 20 ? 'mid' : 'low';
    socRow.querySelectorAll<HTMLButtonElement>('.stepper-btn').forEach((b) => {
      const step = Number(b.dataset.step);
      b.disabled = step < 0 ? startSoc - SOC_STEP < MIN_SOC : startSoc + SOC_STEP > MAX_SOC;
    });
  };
  socRow.querySelectorAll<HTMLButtonElement>('.stepper-btn').forEach((b) => {
    b.addEventListener('click', () => {
      const step = Number(b.dataset.step);
      startSoc = Math.min(MAX_SOC, Math.max(MIN_SOC, startSoc + step));
      renderSoc();
    });
  });
  renderSoc();

  form.appendChild(offline);

  // ---- action ----
  const actions = el(`<div class="planner-actions"></div>`);
  const planButton = el(`
    <button type="submit" class="btn btn-primary planner-go" data-size="lg">
      <span class="spinner hidden" aria-hidden="true"></span>
      <span class="go-label">Plan route</span>
    </button>
  `) as HTMLButtonElement;
  actions.appendChild(planButton);
  // Thorough search: the same rules planner as a background job that checks
  // EVERY corridor charger live, with real progress and cancel.
  const thoroughButton = el(`
    <button type="button" class="btn btn-ghost planner-thorough hidden" data-variant="outline" data-thorough-plan
      title="Check every charger on the corridor (slower, runs in the background)">Thorough search</button>
  `) as HTMLButtonElement;
  actions.appendChild(thoroughButton);
  thoroughButton.addEventListener('click', () => {
    form.dispatchEvent(new CustomEvent('ai-plan', { detail: { engine: 'planner' } }));
  });
  form.appendChild(actions);
  const planLabel = planButton.querySelector('.go-label') as HTMLElement;
  const planSpinner = planButton.querySelector('.spinner') as HTMLElement;

  const setLoading = (loading: boolean, label: string): void => {
    planButton.disabled = loading;
    planLabel.textContent = label;
    planSpinner.classList.toggle('hidden', !loading);
  };

  // Honest live-mode progress: a REAL elapsed timer plus a truthful hint
  // about why a plan can take minutes. No fake progress, no invented
  // percentages. Hidden in mock mode - synthetic plans are instant and
  // must not borrow live-mode claims. Screen readers hear the hint ONCE
  // (role=status on the stable line); the ticking elapsed readout is
  // aria-hidden visual-only so a long wait is never live-region spam.
  const liveBusy = el(`
    <div class="plan-busy hidden">
      <p class="plan-busy-hint" role="status">Live charger checks use safety pacing. A long corridor can take several minutes. Nothing is cached between runs.</p>
      <p class="plan-busy-progress" role="status"></p>
      <button type="button" class="btn btn-ghost plan-busy-cancel hidden" data-variant="outline">Cancel this run</button>
      <div class="plan-busy-recovery hidden">
        <button type="button" class="btn btn-ghost plan-busy-recheck" data-variant="outline">Check status</button>
        <button type="button" class="btn btn-ghost plan-busy-recancel" data-variant="outline">Cancel run</button>
        <p class="hint">The last status was unconfirmed. No retry starts automatically.</p>
        <button type="button" class="btn btn-ghost plan-busy-unlock hidden" data-variant="outline">Unlock controls</button>
      </div>
      <p class="plan-busy-time"><span class="plan-busy-spinner" aria-hidden="true"></span><span class="plan-busy-elapsed" aria-hidden="true">0s elapsed</span></p>
    </div>
  `);
  const busyElapsed = liveBusy.querySelector('.plan-busy-elapsed') as HTMLElement;
  const busyProgress = liveBusy.querySelector('.plan-busy-progress') as HTMLElement;
  const jobCancelButton = liveBusy.querySelector('.plan-busy-cancel') as HTMLButtonElement;
  const recoveryBox = liveBusy.querySelector('.plan-busy-recovery') as HTMLElement;
  const recheckButton = liveBusy.querySelector('.plan-busy-recheck') as HTMLButtonElement;
  const recancelButton = liveBusy.querySelector('.plan-busy-recancel') as HTMLButtonElement;
  const unlockButton = liveBusy.querySelector('.plan-busy-unlock') as HTMLButtonElement;
  let busyTimer: number | null = null;
  let busyStartedAt = 0;
  const startBusy = (): void => {
    if (serverIsMock !== false) return; // only confirmed live mode gets live claims
    // Defensive cleanup: single-flight gives this timer one run owner.
    if (busyTimer !== null) window.clearInterval(busyTimer);
    busyStartedAt = Date.now();
    busyElapsed.textContent = '0s elapsed';
    liveBusy.classList.remove('hidden');
    // 5s cadence for the VISUAL readout; assistive tech never hears ticks.
    busyTimer = window.setInterval(() => {
      busyElapsed.textContent = `${formatElapsedMs(Date.now() - busyStartedAt)} elapsed`;
    }, 5000);
  };
  const stopBusy = (): void => {
    if (busyTimer !== null) {
      window.clearInterval(busyTimer);
      busyTimer = null;
    }
    liveBusy.classList.add('hidden');
    busyProgress.textContent = '';
    jobCancelButton.classList.add('hidden');
    recoveryBox.classList.add('hidden');
    recheckButton.classList.remove('hidden');
    recancelButton.classList.remove('hidden');
    unlockButton.classList.add('hidden');
  };
  form.appendChild(liveBusy);

  // AI planning (hidden unless the server has an AI provider configured).
  const aiBox = el(`
    <div class="ai-box hidden">
      <div class="ai-box-head">
        <span class="ai-spark" aria-hidden="true"></span>
        <span class="ai-box-title">AI planning</span>
      </div>
      <label for="ai-request" class="search-label">Custom instructions for the AI (optional)</label>
      <textarea class="textarea" id="ai-request" rows="3" maxlength="2000" placeholder="e.g. Prefer stops with cafes and clean washrooms, avoid single-plug stations, I like 30-minute breaks"></textarea>
      <p class="hint ai-instructions-hint" data-ai-instructions-saved>Saved on this device and sent with each AI plan.</p>
      ${aiSettingsMarkup()}
      <label for="ai-max-charger-kw" class="search-label">Maximum charger power (kW, optional)</label>
      <input class="input" id="ai-max-charger-kw" data-ai-max-charger-kw type="number" min="1" step="1" inputmode="numeric" placeholder="No limit" aria-describedby="ai-cap-hint" />
      <p class="hint" id="ai-cap-hint">Blank means no cap. A value is an enforced hard ceiling: only certified chargers at or below it are eligible.</p>
      <button type="button" class="btn btn-ghost" data-variant="outline" data-ai-plan>Plan with AI</button>
      <p class="hint">The AI picks from the same live candidates and every choice is validated against the configured leg ceiling and charge/reserve feasibility.</p>
    </div>
  `);
  form.appendChild(aiBox);
  const aiSettings = wireAiSettings(aiBox);
  let aiServerKey = false;
  aiBox.querySelector('[data-ai-plan]')?.addEventListener('click', () => {
    form.dispatchEvent(new CustomEvent('ai-plan'));
  });

  // ONE planning run at a time: the plan and AI submit paths are mutually
  // exclusive. Each planning run opens its own upstream request window
  // (per-run client + limiter on the server), so overlapping UI runs
  // would double the effective request rate against the charger API -
  // never assumed safe. Single flight also gives the shared busy/elapsed
  // readout exactly one owner, so one run's finally can never hide a
  // still-pending run (the shared-timer lifecycle defect from
  // independent review).
  const gate = new SubmitGate();
  let planInFlight = false;
  const setActionsBusy = (busy: boolean): void => {
    planButton.disabled = busy;
    thoroughButton.disabled = busy;
    const aiBtn = aiBox.querySelector<HTMLButtonElement>('[data-ai-plan]');
    if (aiBtn) aiBtn.disabled = busy;
  };
  const setFormBusy = (busy: boolean): void => {
    form.setAttribute('aria-busy', String(busy));
  };

  // Job status is advisory evidence, never a route verdict. While the scan
  // is in flight the unique charger pool is UNKNOWN; zero does not mean empty.
  const JOB_POLL_MS = 2000;
  const planEnvelopeOk = (v: unknown): boolean => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    if (!('plan' in v) || !('ai' in v)) return false;
    const plan = v.plan;
    const ai = v.ai;
    if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) return false;
    if (typeof ai !== 'object' || ai === null || Array.isArray(ai)) return false;
    return 'applied' in ai && typeof ai.applied === 'boolean';
  };
  const startShapeOk = (v: unknown): boolean => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    if (!('jobId' in v) || !('capability' in v) || !('budget' in v)) return false;
    if (typeof v.jobId !== 'string' || v.jobId.length === 0) return false;
    if (typeof v.capability !== 'string' || v.capability.length === 0) return false;
    const budget = v.budget;
    if (typeof budget !== 'object' || budget === null || Array.isArray(budget)) return false;
    if (!('deadlineMs' in budget) || !('maxUpstreamCalls' in budget)) return false;
    const deadline = budget.deadlineMs;
    const calls = budget.maxUpstreamCalls;
    return typeof deadline === 'number' && Number.isFinite(deadline) && deadline > 0 &&
      typeof calls === 'number' && Number.isInteger(calls) && calls > 0;
  };
  const statusShapeOk = (v: unknown, expectedJobId: string): boolean => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    if (!('jobId' in v) || v.jobId !== expectedJobId) return false;
    if (!('state' in v) || typeof v.state !== 'string') return false;
    const state = v.state;
    if (state !== 'running' && state !== 'succeeded' && state !== 'failed' && state !== 'cancelled') return false;
    if (!('progress' in v)) return false;
    const p = v.progress;
    if (p === null) return true;
    if (typeof p !== 'object' || Array.isArray(p)) return false;
    // Named shape for the external snapshot; every field is checked below.
    const fields = p as {
      samplesPlanned?: unknown; samplesCompleted?: unknown; samplesOk?: unknown;
      samplesFailed?: unknown; candidatesPlanned?: unknown; candidatesProcessed?: unknown;
      candidatesDetailed?: unknown; candidateInventoryComplete?: unknown;
    };
    for (const key of ['samplesPlanned', 'samplesCompleted', 'samplesOk', 'samplesFailed',
      'candidatesPlanned', 'candidatesProcessed', 'candidatesDetailed'] as const) {
      const value = fields[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
    }
    return typeof fields.candidateInventoryComplete === 'boolean';
  };
  let jobEngine: 'ai' | 'planner' = 'ai';
  let jobSearchMode: 'smart' | 'thorough' = 'thorough';
  const jobProgressText = (status: PlanJobStatus, cancelling = false): string => {
    if (cancelling) return 'Cancellation requested — waiting for the server to confirm a terminal state.';
    const p = status.progress;
    if (!p) return 'Job accepted. Corridor discovery is starting; the charger inventory is not yet known.';
    if (!p.candidateInventoryComplete) {
      return `Scanning route samples: ${p.samplesCompleted} of ${p.samplesPlanned} responded. Charger inventory is still unknown; remaining counts are minimums only.`;
    }
    if (jobEngine === 'planner' && jobSearchMode === 'smart') {
      return `Smart search: ${p.candidatesPlanned} corridor chargers found; ${p.candidatesProcessed} checked live so far — only the ones each hop can actually use.`;
    }
    if (jobEngine === 'planner') {
      return `Thorough search: ${p.candidatesProcessed} of ${p.candidatesPlanned} corridor chargers checked live (${p.candidatesDetailed} with full detail).`;
    }
    return `AI-selective mode: corridor discovery found ${p.candidatesPlanned} unique chargers. ${p.candidatesProcessed} were checked by tool request; remaining work is unknown until the model finishes.`;
  };

  section.insertBefore(errorBox, form);

  const loadSavedRoute = (draft: SavedRouteDraft): boolean => {
    if (planInFlight) {
      showError(errorBox, 'A plan is already running. Wait for it to finish before editing this saved route.');
      return false;
    }
    if (!savedRouteDraftReady(draft)) {
      showError(errorBox, 'This saved route has invalid coordinates. Reopen it to inspect the record, then pick both places manually.');
      return false;
    }

    // Clear the old drawing and summary only after both refusal guards pass.
    // A busy or invalid draft must leave the current map and results intact.
    clearTrip(map);
    root.querySelector('.plan-results')?.remove();
    originField.setSavedPlace(draft.origin);
    destField.setSavedPlace(draft.destination);
    hideError(errorBox);

    savedReview.replaceChildren();
    const title = el('<p class="review-title"></p>');
    title.textContent = draft.reviewTitle ?? 'Editing saved route — review before planning';
    const intro = el('<p>Origin, destination and known vehicle facts were copied from the saved trip. No saved record changes until you explicitly save a new plan.</p>');
    const list = el('<ul></ul>');
    for (const note of draft.reviewNotes) {
      const item = document.createElement('li');
      item.textContent = note;
      list.appendChild(item);
    }
    const submitNote = el('<p>Plan or Plan with AI starts a new manual run. Start charge remains at the value shown below and must be reviewed.</p>');
    savedReview.append(title, intro, list, submitNote);
    savedReview.classList.remove('hidden');
    restoreVehicleDraft(draft.vehicle);
    if (window.innerWidth <= 720) {
      root.classList.add('open');
      document.getElementById('sheet-open')?.setAttribute('aria-expanded', 'true');
      document.getElementById('sheet-open')?.classList.add('hidden');
    }
    const drawer = document.getElementById('trips-drawer');
    if (window.innerWidth <= 720 && drawer && !drawer.classList.contains('hidden')) {
      const input = originField.input;
      queueMicrotask(() => {
        if (input.isConnected && drawer.classList.contains('hidden')) {
          input.focus({ preventScroll: true });
        }
      });
    } else {
      originField.input.focus();
    }
    return true;
  };

  const savedVehicleStillPending = (): boolean => catalogState === 'loading' && pendingSavedVehicle != null;
  const refusePendingSavedVehicle = (): boolean => {
    if (!savedVehicleStillPending()) return false;
    showError(errorBox, 'Waiting for the saved vehicle selection to finish loading — review it before planning.');
    return true;
  };

  form.addEventListener('ai-plan', async (event: Event) => {
    if (refusePendingSavedVehicle()) return;
    const detail = (event as CustomEvent<{ engine?: string; searchMode?: string } | null>).detail;
    const engine: 'ai' | 'planner' = detail?.engine === 'planner' ? 'planner' : 'ai';
    const searchMode: 'smart' | 'thorough' = detail?.searchMode === 'smart' ? 'smart' : 'thorough';
    if (!origin.hit || !destination.hit) {
      showError(errorBox, 'Pick both a starting point and a destination from the suggestions first.');
      (origin.hit ? destField.input : originField.input).focus();
      return;
    }
    const aiRequestEl = document.getElementById('ai-request') as HTMLTextAreaElement | null;
    const customRequest = engine === 'ai' ? aiRequestEl?.value.trim() || undefined : undefined;
    const capRaw = aiBox.querySelector<HTMLInputElement>('[data-ai-max-charger-kw]')?.value.trim() || '';
    let maxChargerKw: number | undefined;
    if (capRaw) {
      const parsedCap = Number(capRaw);
      if (!Number.isFinite(parsedCap) || parsedCap <= 0) {
        showError(errorBox, 'Maximum charger power must be a positive number, or leave it blank for no limit.');
        aiBox.querySelector<HTMLInputElement>('[data-ai-max-charger-kw]')?.focus();
        return;
      }
      maxChargerKw = parsedCap;
    }
    const vehicleResult = readVehicleSelection(vehicleRow);
    if (vehicleResult.kind === 'invalid') {
      showError(errorBox, vehicleResult.reason);
      vehicleRow.querySelector<HTMLElement>('input[data-real-world], select[data-vehicle]')?.focus();
      return;
    }
    // AI runs need a key: the server's own, or one saved on this device.
    if (engine === 'ai' && !aiServerKey && !gate.inFlight() && !(await aiSettings.hasDeviceKey())) {
      showError(errorBox, 'Add your AI API key in AI settings first — it stays on this device.');
      aiSettings.revealKeyField();
      return;
    }
    // One planning run at a time - a second run while one is in flight
    // would double the upstream request window and orphan the shared
    // busy readout. Buttons are already disabled; this is the fail-closed
    // backstop for any submit that fires anyway.
    if (!gate.tryBegin()) return;
    jobEngine = engine;
    jobSearchMode = searchMode;
    planInFlight = true;
    setFormBusy(true);
    setActionsBusy(true);
    const aiButton = engine === 'planner'
      ? (searchMode === 'smart' ? planButton : thoroughButton)
      : aiBox.querySelector('[data-ai-plan]') as HTMLButtonElement | null;
    hideError(errorBox);
    startBusy();
    jobCancelButton.classList.remove('hidden');
    jobCancelButton.disabled = true; // no capability yet: cannot cancel
    // Capability and id live only in these closure variables for this page
    // session. Never stored, logged, or put in a URL. A reload loses them.
    let job: PlanJobStart | null = null;
    let cancelRequested = false;
    const onCancel = (): void => {
      if (!job || cancelRequested) return;
      cancelRequested = true;
      jobCancelButton.disabled = true;
      busyProgress.textContent = 'Cancellation requested — confirming with the server.';
      const active = job;
      // Never claim cancellation until the server reports a terminal state.
      // A failed DELETE leaves the run active, so keep polling and allow retry.
      void api.cancelPlanJob(active.jobId, active.capability).then(
        () => { /* status polling still has to confirm the terminal state */ },
        () => {
          cancelRequested = false;
          jobCancelButton.disabled = false;
          busyProgress.textContent = 'Cancellation could not be confirmed. The run may still be active; you can try again.';
        },
      );
    };
    jobCancelButton.addEventListener('click', onCancel);
    let focusOnSettle: HTMLElement | null = null;
    // A job whose terminal state was never observed is NOT finished: the
    // server's single slot may still be occupied. Keep the UI guard held.
    let startedOk = false;
    let terminalConfirmed = false;
    let uncertain = false;
    const releaseUi = (): void => {
      stopBusy();
      setFormBusy(false);
      setActionsBusy(false);
      gate.end();
      planInFlight = false;
    };
    const settleTerminal = (status: PlanJobStatus): void => {
      terminalConfirmed = true;
      if (status.state === 'succeeded') {
        if (!planEnvelopeOk(status.result)) {
          throw new ApiError('The job response was malformed: it did not include a usable route.', 'malformed_plan', 200);
        }
        const { plan, ai } = status.result as { plan: TripPlan; ai: { applied: boolean; notes?: string; reason?: string } };
        onPlanAvailable(plan, map, errorBox, { maxChargerKw });
        if (engine === 'planner' && searchMode === 'smart') {
          toast('Route planned — every chosen stop was checked live.');
        } else if (engine === 'planner') {
          toast('Thorough search complete — every corridor charger was checked live.');
        } else if (ai.applied) {
          toast(ai.notes ? `AI plan applied: ${ai.notes}` : 'AI plan applied.');
        } else if (ai.reason) {
          toast(`Computed plan shown — ${ai.reason}`, 'warn', 6000);
        }
      } else if (status.state === 'cancelled') {
        showError(errorBox, 'The server confirmed cancellation. No plan was saved and no retry was started.');
      } else if (status.state === 'failed') {
        throw new ApiError(
          status.error?.message ?? 'The planning job failed.',
          status.error?.code ?? 'job_failed',
          422,
          status.error?.cause,
        );
      }
    };
    const wireRecovery = (active: PlanJobStart): void => {
      recoveryBox.classList.remove('hidden');
      let pending = false;
      const finish = (): void => {
        recheckButton.removeEventListener('click', onRecheck);
        recancelButton.removeEventListener('click', onRecancel);
        pending = false;
        recheckButton.disabled = false;
        recancelButton.disabled = false;
        releaseUi();
        if (document.activeElement === document.body) aiButton?.focus({ preventScroll: true });
      };
      const check = async (): Promise<void> => {
        if (pending) return;
        pending = true;
        recheckButton.disabled = true;
        recancelButton.disabled = true;
        try {
          const raw: unknown = await api.planJobStatus(active.jobId, active.capability);
          if (!statusShapeOk(raw, active.jobId)) {
            throw new ApiError('The job status response was malformed.', 'malformed_status', 200);
          }
          const status = raw as unknown as PlanJobStatus;
          if (status.state === 'running') {
            busyProgress.textContent = jobProgressText(status);
            showError(errorBox, 'The run is still active. Check again when ready; no retry was started.');
            pending = false;
            recheckButton.disabled = false;
            recancelButton.disabled = false;
            return;
          }
          // A confirmed terminal state always releases the guard, even when
          // rendering a failed/malformed result throws.
          try { settleTerminal(status); } finally { finish(); }
        } catch (err) {
          pending = false;
          recheckButton.disabled = false;
          recancelButton.disabled = false;
          if (err instanceof ApiError && err.code === 'job_not_found') {
            showError(errorBox, 'This run is no longer available — the server restarted or the job expired. Nothing is retried automatically; start a new run.');
            finish();
            return;
          }
          showPlanningError(errorBox, err, 'Status could not be confirmed.');
        }
      };
      const onRecheck = (): void => { void check(); };
      const onRecancel = (): void => {
        if (pending) return;
        pending = true;
        recheckButton.disabled = true;
        recancelButton.disabled = true;
        void api.cancelPlanJob(active.jobId, active.capability).then(
          () => { pending = false; void check(); },
          () => {
            pending = false;
            recheckButton.disabled = false;
            recancelButton.disabled = false;
            showError(errorBox, 'Cancellation could not be sent. Check status before starting another run.');
          },
        );
      };
      recheckButton.addEventListener('click', onRecheck);
      recancelButton.addEventListener('click', onRecancel);
    };
    try {
      // Decrypted just-in-time for this one request; only AI runs send it.
      const aiAuth = engine === 'ai' ? await aiSettings.readAuth() : undefined;
      if (serverHosted) {
        // One synchronous request: no job id, so nothing to cancel or recover.
        jobCancelButton.classList.add('hidden');
        busyProgress.textContent = 'Planning in one request — this can take a few minutes on a long corridor.';
        const syncRequest: AiPlanRequest = {
          origin: { label: origin.hit.label, lat: origin.hit.lat, lon: origin.hit.lon },
          destination: { label: destination.hit.label, lat: destination.hit.lat, lon: destination.hit.lon },
          startSocPct: startSoc,
          ...(vehicleResult.kind === 'ok' ? { vehicle: vehicleResult.vehicle } : {}),
          ...(maxChargerKw === undefined ? {} : { maxChargerKw }),
        };
        const envelope = engine === 'planner'
          ? { plan: (await api.plan({ ...syncRequest, searchMode })).plan, ai: { applied: false } }
          : await api.aiPlan({ ...syncRequest, ...(customRequest ? { request: customRequest } : {}) }, aiAuth);
        settleTerminal({ jobId: 'sync', state: 'succeeded', startedAt: 0, finishedAt: 0, progress: null, result: envelope });
        return;
      }
      const rawStart: unknown = await api.startPlanJob({
        origin: { label: origin.hit.label, lat: origin.hit.lat, lon: origin.hit.lon },
        destination: { label: destination.hit.label, lat: destination.hit.lat, lon: destination.hit.lon },
        startSocPct: startSoc,
        ...(vehicleResult.kind === 'ok' ? { vehicle: vehicleResult.vehicle } : {}),
        ...(customRequest ? { request: customRequest } : {}),
        ...(maxChargerKw === undefined ? {} : { maxChargerKw }),
        ...(engine === 'planner' ? { engine: 'planner' as const, searchMode } : {}),
      }, aiAuth);
      if (!startShapeOk(rawStart)) {
        throw new ApiError('The job start response was malformed.', 'malformed_job', 200);
      }
      const startedJob = rawStart as PlanJobStart;
      startedOk = true;
      job = startedJob;
      jobCancelButton.disabled = false;
      // Finite polling window: an absent terminal state must fail loudly,
      // never leave the submit guard held forever.
      const deadline = Date.now() + startedJob.budget.deadlineMs + 30_000;
      let terminal: PlanJobStatus | null = null;
      while (Date.now() < deadline) {
        const rawStatus: unknown = await api.planJobStatus(startedJob.jobId, startedJob.capability);
        if (!statusShapeOk(rawStatus, startedJob.jobId)) {
          throw new ApiError('The job status response was malformed.', 'malformed_status', 200);
        }
        const status = rawStatus as unknown as PlanJobStatus;
        busyProgress.textContent = jobProgressText(status, cancelRequested);
        if (status.state !== 'running') { terminal = status; break; }
        await new Promise<void>((resolve) => window.setTimeout(() => resolve(), JOB_POLL_MS));
      }
      if (!terminal) {
        throw new ApiError('The run did not report a terminal state before its deadline.', 'job_timeout', 200);
      }
      settleTerminal(terminal);
    } catch (err) {
      clearTrip(map);
      document.getElementById('planner-panel')?.querySelector('.plan-results')?.remove();
      const lost = err instanceof ApiError && err.code === 'job_not_found';
      uncertain = startedOk && !terminalConfirmed && !lost;
      if (uncertain) {
        if (job) {
          wireRecovery(job);
          showError(errorBox, 'This run has no confirmed terminal state. Use Check status or Cancel run below; no retry starts automatically. New runs stay blocked until it is confirmed.');
        } else {
          // The start response failed before any id/capability arrived; the
          // server may still have accepted the run and we cannot query it.
          showError(errorBox, 'The start response failed before a job reference arrived. A run may still be active on the server; new runs stay blocked. Confirm on the server before reloading.');
          recoveryBox.classList.remove('hidden');
          recheckButton.classList.add('hidden');
          recancelButton.classList.add('hidden');
          unlockButton.classList.remove('hidden');
          unlockButton.addEventListener('click', () => {
            releaseUi();
            toast('Controls unlocked without a confirmed job state. Confirm on the server before starting another run.', 'warn', 8000);
          }, { once: true });
        }
      } else if (lost) {
        showError(errorBox, 'This run is no longer available — the server restarted or the job expired. Nothing is retried automatically; start a new run.');
      } else {
        showPlanningError(errorBox, err, engine !== 'planner' ? 'AI planning failed.'
          : searchMode === 'smart' ? 'Planning failed.' : 'Thorough search failed.');
      }
      if (!uncertain) focusOnSettle = aiButton;
    } finally {
      jobCancelButton.removeEventListener('click', onCancel);
      jobCancelButton.disabled = false;
      // One call per state: uncertain keeps controls live for recheck/cancel.
      setFormBusy(uncertain);
      setActionsBusy(uncertain);
      if (!uncertain) {
        stopBusy();
        gate.end();
        planInFlight = false;
      }
      // Restore only focus actually lost by disabling the submit control.
      if (document.activeElement === document.body) {
        focusOnSettle?.focus({ preventScroll: true });
      }
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (refusePendingSavedVehicle()) return;
    if (!origin.hit || !destination.hit) {
      showError(errorBox, 'Pick both a starting point and a destination from the suggestions.');
      return;
    }
    // LIVE plans run as a background job: a long highway corridor can take
    // longer than one HTTP request may stay open, and the job gives real
    // progress plus cancel. Synthetic (mock) plans stay instant and sync.
    if (serverIsMock === false && !serverHosted) {
      form.dispatchEvent(new CustomEvent('ai-plan', { detail: { engine: 'planner', searchMode: 'smart' } }));
      return;
    }
    const vehicleResult = readVehicleSelection(vehicleRow);
    if (vehicleResult.kind === 'invalid') {
      // Inline validation naming the missing input; the resolved origin and
      // destination are kept exactly as picked - nothing is cleared.
      showError(errorBox, vehicleResult.reason);
      return;
    }

    // One planning run at a time - see the gate declaration above.
    if (!gate.tryBegin()) return;
    planInFlight = true;
    setFormBusy(true);
    setLoading(true, serverIsMock === null ? 'Planning route…' : serverIsMock ? 'Planning synthetic route…' : 'Planning live route…');
    setActionsBusy(true);
    hideError(errorBox);
    startBusy();
    let focusOnSettle: HTMLElement | null = null;
    try {
      const req: PlanRequest = {
        origin: { label: origin.hit.label, lat: origin.hit.lat, lon: origin.hit.lon },
        destination: { label: destination.hit.label, lat: destination.hit.lat, lon: destination.hit.lon },
        startSocPct: startSoc,
      };
      if (vehicleResult.kind === 'ok') req.vehicle = vehicleResult.vehicle;
      const { plan } = await api.plan(req);
      onPlanAvailable(plan, map, errorBox);
    } catch (err) {
      clearTrip(map);
      document.getElementById('planner-panel')?.querySelector('.plan-results')?.remove();
      showPlanningError(errorBox, err, 'Planning failed.');
      // Context restore: the disabled button lost focus to <body> during
      // the wait - land back on the retry control once it re-enables.
      focusOnSettle = planButton;
    } finally {
      stopBusy();
      setFormBusy(false);
      setLoading(false, 'Plan route');
      setActionsBusy(false);
      gate.end();
      planInFlight = false;
      // Keyboard focus returns to the retry control WITHOUT scrolling:
      // the failure is already revealed in place (renderPlanFailure
      // aligned it to the top); a scrolling focus would push it back
      // below the fold (the mobile long-error defect from rendered
      // review).
      // Restore only focus actually lost by disabling the submit control.
      // Do not interrupt someone who moved to another field during the wait.
      if (document.activeElement === document.body) {
        focusOnSettle?.focus({ preventScroll: true });
      }
    }
  });

  return { loadSavedRoute };
}

interface DrawablePlan {
  geometry: Array<[number, number]>;
  origin: { lat: number; lon: number; label: string };
  destination: { lat: number; lon: number; label: string };
  stops: Array<{ lat: number; lon: number; label: string; brand: string }>;
  stopsKnown: boolean;
}

function planRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function drawablePlan(value: unknown): DrawablePlan | null {
  const raw = planRecord(value);
  if (!raw || !Array.isArray(raw.geometry) || raw.geometry.length < 2) return null;
  const geometry: Array<[number, number]> = [];
  for (const point of raw.geometry) {
    const p = planRecord(point);
    const lat = p?.lat, lon = p?.lon;
    if (stationDirectionsUrl(lat, lon) == null) return null;
    geometry.push([lon as number, lat as number]);
  }
  const origin = planRecord(raw.origin);
  const destination = planRecord(raw.destination);
  if (!origin || !destination) return null;
  const originLat = origin.lat, originLon = origin.lon;
  const destinationLat = destination.lat, destinationLon = destination.lon;
  if (stationDirectionsUrl(originLat, originLon) == null ||
      stationDirectionsUrl(destinationLat, destinationLon) == null) return null;
  if (!Array.isArray(raw.stops)) return null;
  const stopsKnown = true;
  const stops: DrawablePlan['stops'] = [];
  {
    for (const entry of raw.stops as unknown[]) {
      const station = planRecord(planRecord(entry)?.station);
      if (!station) return null;
      const lat = station.lat, lon = station.lon;
      if (stationDirectionsUrl(lat, lon) == null) return null;
      stops.push({
        lat: lat as number, lon: lon as number,
        label: typeof station.name === 'string' ? station.name : 'Unknown station',
        brand: typeof station.brand === 'string' ? station.brand : 'other',
      });
    }
  }
  return {
    geometry,
    origin: { lat: originLat as number, lon: originLon as number, label: typeof origin.label === 'string' ? origin.label : 'Origin' },
    destination: { lat: destinationLat as number, lon: destinationLon as number, label: typeof destination.label === 'string' ? destination.label : 'Destination' },
    stops, stopsKnown,
  };
}

export function onPlanAvailable(plan: TripPlan, map: maplibregl.Map, errorBox?: HTMLElement, constraints?: DecisionConstraints): void {
  const raw = planRecord(plan);
  closeStopSheet({ restoreFocus: false });
  if (!raw) {
    clearTrip(map);
    document.getElementById('planner-panel')?.querySelector('.plan-results')?.remove();
    throw new Error('The route response was malformed. Please try again.');
  }
  const drawable = drawablePlan(raw);
  const detailsTrip: StopDetailsTrip | null = Array.isArray(raw.stops) ? {
    source: 'plan',
    stops: raw.stops as unknown[],
    originLabel: planRecord(raw.origin)?.label,
    destinationLabel: planRecord(raw.destination)?.label,
    totalDistanceKm: planRecord(raw.totals)?.distanceKm,
    cards: () => document.querySelector('#planner-panel .plan-results .stops'),
    cardSelector: '.stop-card',
  } : null;
  if (drawable) drawTrip(map, drawable, detailsTrip ? stopDetailsMapOptions(map, detailsTrip) : {});
  else clearTrip(map);
  const panel = document.getElementById('planner-panel') as HTMLElement;
  panel.querySelector<HTMLElement>('.saved-route-review')?.classList.add('hidden');
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((w): w is string => typeof w === 'string') : [];
  const displayPlan = {
    ...raw,
    warnings: drawable ? warnings : [...warnings, 'Map route unavailable — the route facts are shown, but drawing was refused because geometry or stop coordinates were missing or invalid.'],
  } as TripPlan;
  renderPlanPanel(panel, map, displayPlan, constraints);
  if (detailsTrip) wireStopDetailButtons(map, detailsTrip, '.stop-card [data-stop-details]');
  if (!drawable && errorBox) showError(errorBox, 'Map route unavailable — route facts are still shown; geometry or a stop coordinate was invalid.');
  if (window.innerWidth <= 720) {
    panel.classList.add('open');
    // keep the FAB's expanded state true for assistive tech
    document.getElementById('sheet-open')?.setAttribute('aria-expanded', 'true');
    document.getElementById('sheet-open')?.classList.add('hidden');
  }
  // A successful plan should land on its answer, not leave the reader at the
  // top of the form. Reveal the summary when focus is still on the submit
  // control (or nowhere); never yank the viewport away from a field the user
  // deliberately reached while the plan was running.
  const results = panel.querySelector<HTMLElement>('.plan-results');
  const active = document.activeElement;
  const revealResults = active === document.body
    || active === document.documentElement
    || (active instanceof HTMLElement && active.matches('.planner-go, [data-thorough-plan], [data-ai-plan]'));
  if (results && revealResults) {
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    results.setAttribute('tabindex', '-1');
    results.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    results.focus({ preventScroll: true });
  }
}

type VehicleSelectionResult =
  | { kind: 'none' }
  | { kind: 'ok'; vehicle: PlanRequest['vehicle'] }
  | { kind: 'invalid'; reason: string };

/**
 * Read the vehicle selection from the form. Returns 'invalid' with an
 * explicit reason when a required input is missing - the real-world range
 * is the user's input and can never be silently skipped (claims never
 * substitute for it).
 */
function readVehicleSelection(vehicleRow: HTMLElement): VehicleSelectionResult {
  const select = vehicleRow.querySelector<HTMLSelectElement>('select[data-vehicle]');
  if (!select) return { kind: 'none' };
  if (select.value === 'default') return { kind: 'none' };

  if (select.value === 'custom') {
    const kwh = Number(vehicleRow.querySelector<HTMLInputElement>('input[data-custom-kwh]')?.value);
    // custom real-world input lives in the custom box: read within vehicleRow
    const rw = Number(vehicleRow.querySelector<HTMLInputElement>('input[data-real-world]')?.value);
    if (!Number.isFinite(kwh) || kwh < 5 || kwh > 250) {
      return { kind: 'invalid', reason: 'Enter a plausible battery size (kWh) for the custom vehicle.' };
    }
    if (!Number.isFinite(rw) || rw < 20 || rw > 1500) {
      return {
        kind: 'invalid',
        reason: 'Enter your real-world range for the custom vehicle - it cannot be left empty, and manufacturer claims never substitute for it.',
      };
    }
    return { kind: 'ok', vehicle: { custom: { batteryKwh: kwh, realWorldRangeKm: rw } } };
  }

  const entry = select.value;
  const rw = Number(vehicleRow.querySelector<HTMLInputElement>('input[data-real-world]')?.value);
  if (!Number.isFinite(rw) || rw < 20 || rw > 1500) {
    return {
      kind: 'invalid',
      reason:
        'Enter your real-world range with this vehicle (km) - it is required for planning; the manufacturer claim cannot stand in for it.',
    };
  }
  return { kind: 'ok', vehicle: { entryId: entry, realWorldRangeKm: rw } };
}

function buildVehicleSelect(vehicleRow: HTMLElement, catalog: VehicleCatalogEntry[], defaultId: string, loading = false): void {
  vehicleRow.innerHTML = '';

  const label = el(`<label class="vehicle-label" for="vehicle-select">Vehicle</label>`);
  const grouped = new Map<string, VehicleCatalogEntry[]>();
  for (const c of catalog) {
    if (c.id === defaultId) continue;
    const list = grouped.get(c.make) ?? [];
    list.push(c);
    grouped.set(c.make, list);
  }
  const options = [...grouped.entries()]
    .map(
      ([make, entries]) =>
        `<optgroup label="${escapeHtml(make)}">${entries
          .map(
            (c) =>
              `<option value="${c.id}">${escapeHtml(c.model)} (${escapeHtml(c.variantLabel)}) — claim ${c.claimedRangeKm} km</option>`,
          )
          .join('')}</optgroup>`,
    )
    .join('');
  const select = el(`
    <select class="select" id="vehicle-select" data-vehicle>
      <option value="default">Tata Harrier EV · 75 kWh</option>
      ${options}
      ${loading ? '<option value="loading" disabled>Loading vehicles…</option>' : ''}
      <option value="custom">Custom vehicle…</option>
    </select>
  `) as unknown as HTMLSelectElement;
  // The photo is a quiet footnote to the chooser: select first, then the car.
  const photoPanel = el(`<div class="vehicle-photo-panel" data-vehicle-photo></div>`);
  const claimNote = el(`<p class="hint vehicle-claim hidden"></p>`);
  const rangeWrap = el(`<div class="real-world-range hidden"></div>`);
  const customWrap = el(`<div class="custom-vehicle hidden"></div>`);
  vehicleRow.append(label, select, photoPanel, claimNote, rangeWrap, customWrap);
  const updatePhoto = (): void => {
    if (select.value === 'custom') renderVehiclePhoto(photoPanel, 'custom', 'Custom vehicle');
    else if (select.value === 'default') renderVehiclePhoto(photoPanel, defaultId, 'Tata Harrier EV (75 kWh)');
    else {
      const entry = catalog.find(c => c.id === select.value);
      renderVehiclePhoto(photoPanel, entry?.id ?? null, entry ? `${entry.make} ${entry.model}` : 'Selected vehicle');
    }
  };
  updatePhoto();

  select.addEventListener('change', () => {
    claimNote.classList.add('hidden');
    rangeWrap.classList.add('hidden');
    customWrap.classList.add('hidden');
    claimNote.textContent = '';
    rangeWrap.innerHTML = '';
    customWrap.innerHTML = '';
    updatePhoto();

    if (select.value === 'default') {
      return;
    }
    if (select.value === 'custom') {
      customWrap.classList.remove('hidden');
      customWrap.innerHTML = `
        <div class="field-row"><label for="custom-kwh">Battery size (kWh)</label>
          <input class="input" id="custom-kwh" data-custom-kwh type="number" min="5" max="250" step="0.1" placeholder="60" /></div>
        <div class="field-row"><label for="custom-range">Your real-world range (km)</label>
          <input class="input" id="custom-range" data-real-world type="number" min="20" max="1500" step="1" placeholder="350" /></div>
        <p class="hint">Real-world range is your input — we never derive it from manufacturer claims.</p>`;
      return;
    }
    const entry = catalog.find((c) => c.id === select.value);
    if (!entry) return;
    claimNote.textContent = `Manufacturer claim: ${entry.claimedRangeKm} km (MIDC) — not real-world range.`;
    claimNote.classList.remove('hidden');
    rangeWrap.classList.remove('hidden');
    rangeWrap.innerHTML = `
      <div class="field-row">
        <label for="rw-range">Your real-world range with this car (km)</label>
        <input class="input" id="rw-range" data-real-world type="number" min="20" max="1500" step="1" placeholder="e.g. 300" />
      </div>
      <p class="hint warn-hint">Required: planning needs your real-world range. Claims cannot stand in for it.</p>`;
  });
}

/** One origin/destination search field with debounced autocomplete. */
function makeSearchField(
  labelText: string,
  placeholder: string,
  field: 'origin' | 'destination',
  onPicked: (hit: GeocodeHit | null) => void,
): {
  wrap: HTMLElement;
  input: HTMLInputElement;
  invalidateSuggestions: () => void;
  setSavedPlace: (place: { label: string; lat: number; lon: number }) => void;
  /** Resolve a well-known place name through the normal geocoder and pick it. */
  setPlace: (query: string) => Promise<boolean>;
  /** Pick a known place without a network round-trip. */
  setHit: (hit: GeocodeHit) => void;
  /** Swap moves a resolved place between fields without an input event. */
  syncPicked: (isPicked: boolean) => void;
  /** Keep the clear affordance in step after a programmatic value change. */
  syncClear: () => void;
} {
  const letter = field === 'origin' ? 'A' : 'B';
  const popupId = `place-options-${field}`;
  const wrap = el(`
    <div class="search-field" data-field="${field}">
      <label class="search-label" for="${popupId}-input">${labelText}</label>
      <div class="search-box">
        <span class="search-icon" aria-hidden="true">${letter}</span>
        <input class="input" id="${popupId}-input" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${popupId}" placeholder="${placeholder}" aria-label="${labelText}" />
        <button type="button" class="search-clear" aria-label="Clear ${labelText}" tabindex="-1" hidden><svg viewBox="0 0 12 12" aria-hidden="true" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg></button>
        <div id="${popupId}" class="suggestions hidden" role="listbox" aria-label="${labelText} suggestions"></div>
      </div>
      <div class="place-nudge hidden" data-place-nudge></div>
      <span class="visually-hidden" role="status" aria-live="polite" data-place-status></span>
    </div>
  `);
  const input = wrap.querySelector('input') as HTMLInputElement;
  const list = wrap.querySelector('.suggestions') as HTMLElement;
  const placeStatus = wrap.querySelector('[data-place-status]') as HTMLElement;
  const nudge = wrap.querySelector('[data-place-nudge]') as HTMLElement;
  const clearButton = wrap.querySelector('.search-clear') as HTMLButtonElement;
  const syncClear = (): void => { clearButton.hidden = input.value.trim().length === 0; };
  // Latest suggestions for the CURRENT text; a nudge may offer the top one,
  // but nothing is ever picked without an explicit tap.
  let lastHits: GeocodeHit[] = [];
  let picked = false;
  const hideNudge = (): void => { nudge.classList.add('hidden'); nudge.replaceChildren(); wrap.classList.remove('is-unresolved'); };
  const pickHit = (h: GeocodeHit): void => {
    session.invalidate();
    input.value = h.label;
    picked = true;
    syncClear();
    onPicked(h);
    hideList();
    hideNudge();
    input.dispatchEvent(new Event('picked'));
  };
  const offerNudge = (): void => {
    const top = lastHits[0];
    if (picked || !top || input.value.trim().length < 2) { hideNudge(); return; }
    wrap.classList.add('is-unresolved');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'place-nudge-use';
    button.innerHTML = '<span class="place-nudge-dot" aria-hidden="true"></span>';
    button.appendChild(document.createTextNode('Use '));
    const strong = document.createElement('strong');
    strong.textContent = top.label;
    button.appendChild(strong);
    button.appendChild(document.createTextNode('?'));
    button.addEventListener('click', () => { pickHit(top); input.focus({ preventScroll: true }); });
    const note = document.createElement('span');
    note.className = 'place-nudge-note';
    note.textContent = 'Not picked yet';
    nudge.replaceChildren(note, button);
    nudge.classList.remove('hidden');
  };
  const optionId = (index: number): string => `${popupId}-option-${index}`;
  const showList = (): void => { list.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true'); };
  const hideList = (): void => { list.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); clearActive(); };

  let debounce: ReturnType<typeof setTimeout> | null = null;
  let activeIndex = -1;
  // Ordering guard for this field's geocode responses: a stale response
  // (late after a newer query, after the query was cleared, or after a
  // pick) must never repopulate or reopen the list. Pure module - see
  // geocode-session.test.ts for the deterministic ordering regressions.
  const session = new GeocodeSession();
  const options = (): HTMLElement[] =>
    Array.from(list.querySelectorAll<HTMLElement>('.suggestion-item[role="option"]'));
  const clearActive = (): void => {
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
    options().forEach((node) => { node.classList.remove('active'); node.setAttribute('aria-selected', 'false'); });
  };
  const setActive = (idx: number): void => {
    const active = options()[idx];
    clearActive();
    if (!active) return;
    active.classList.add('active');
    active.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', active.id);
    activeIndex = idx;
  };

  // Swap changes the field without emitting input. Cancel both pending
  // debounce and response ownership without touching its picked coordinates.
  const invalidateSuggestions = (): void => {
    session.invalidate();
    if (debounce) clearTimeout(debounce);
    debounce = null;
    hideList();
    list.replaceChildren();
  };

  input.addEventListener('input', () => {
    syncClear();
    onPicked(null);
    picked = false;
    lastHits = [];
    hideNudge();
    invalidateSuggestions(); // old query choices and responses are stale
    const q = input.value.trim();
    if (q.length < 2) {
      hideList();
      list.innerHTML = '';
      return;
    }
    debounce = setTimeout(async () => {
      // This dispatched query owns the list from here: late responses for
      // older sessions (or after a clear/pick) are discarded by the guard.
      const token = session.begin();
      try {
        const { hits } = await api.geocode(q);
        // Stale response, or focus left the field (blur orphan: the list
        // must not reopen while the user is elsewhere) - apply nothing.
        if (!session.isCurrent(token) || document.activeElement !== input) return;
        clearActive();
        list.innerHTML = '';
        lastHits = hits;
        if (hits.length === 0) {
          list.innerHTML = `<div class="suggestion-item is-empty">No places found — try the nearest town.</div>`;
          placeStatus.textContent = 'No places found. Try the nearest town.';
          showList();
          return;
        }
        const seen = new Set<string>();
        for (const h of hits) {
          // identity: name + rounded coords + admin context - Photon can
          // return the same OSM place under slightly different labels
          const key = `${h.name}::${h.lat.toFixed(3)},${h.lon.toFixed(3)}::${h.state ?? ''}::${h.city ?? ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const index = seen.size - 1;
          const item = el(`<button type="button" tabindex="-1" id="${optionId(index)}" class="suggestion-item" role="option" aria-selected="false">${escapeHtml(h.label)}</button>`);
          // The session is complete on pick: pending stragglers must not
          // reopen the list over the finished selection.
          item.addEventListener('click', () => pickHit(h));
          item.addEventListener('mousemove', () => setActive(index));
          list.appendChild(item);
        }
        placeStatus.textContent = `${seen.size} place${seen.size === 1 ? '' : 's'} found. Use arrow keys and Enter to pick.`;
        showList();
      } catch {
        // A stale request's error must not hide a NEWER query's list.
        if (!session.isCurrent(token)) return;
        hideList();
      }
    }, 220);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !list.classList.contains('hidden')) {
      // Dismiss the innermost popup first. Do not clear the search input
      // through its native Escape action or close the entire mobile sheet.
      e.preventDefault();
      e.stopPropagation();
      invalidateSuggestions();
      return;
    }
    const items = options();
    if (items.length === 0 || list.classList.contains('hidden')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = activeIndex < 0
        ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
        : (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      setActive(activeIndex);
      (items[activeIndex] as HTMLElement)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      (items[activeIndex] as HTMLElement)?.click();
    }
  });

  input.addEventListener('blur', () => {
    // Allow suggestion clicks to register, but do not let an old blur
    // hide choices after the user has already returned to this field.
    setTimeout(() => {
      if (document.activeElement !== input) { hideList(); offerNudge(); }
    }, 180);
  });
  input.addEventListener('focus', () => {
    hideNudge();
    if (list.children.length > 0) showList();
  });

  clearButton.addEventListener('click', () => {
    input.value = '';
    syncClear();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  });

  // mobile: open panel when focusing search
  input.addEventListener('focus', () => {
    const panel = document.getElementById('planner-panel');
    if (window.innerWidth <= 720 && panel && !panel.classList.contains('open')) {
      panel.classList.add('open');
      document.getElementById('sheet-open')?.setAttribute('aria-expanded', 'true');
      document.getElementById('sheet-open')?.classList.add('hidden');
    }
  });

  // Saved coordinates come from storage, never from the geocoder. Invalidate
  // any pending query/response first so a late result cannot replace the
  // exact place the user chose when replanning.
  const setSavedPlace = (place: { label: string; lat: number; lon: number }): void => {
    onPicked(null);
    invalidateSuggestions();
    input.value = place.label;
    onPicked({ ...place, name: place.label, city: null, state: null, country: null });
    picked = true;
    syncClear();
    hideNudge();
    input.dispatchEvent(new Event('picked'));
  };

  const syncPicked = (isPicked: boolean): void => {
    picked = isPicked;
    lastHits = [];
    hideNudge();
  };

  const setPlace = async (query: string): Promise<boolean> => {
    const q = query.trim();
    if (!q) return false;
    invalidateSuggestions();
    const token = session.begin();
    input.value = q;
    syncClear();
    onPicked(null);
    picked = false;
    try {
      const { hits } = await api.geocode(q);
      if (!session.isCurrent(token)) return false;
      const best = hits.find((h) => h.name.toLowerCase() === q.toLowerCase())
        ?? hits.find((h) => h.label.toLowerCase().startsWith(q.toLowerCase()))
        ?? hits[0];
      if (!best) return false;
      pickHit(best);
      return true;
    } catch {
      return false;
    }
  };

  const setHit = (hit: GeocodeHit): void => { pickHit(hit); };

  return { wrap, input, invalidateSuggestions, setSavedPlace, setPlace, setHit, syncPicked, syncClear };
}

function showError(box: HTMLElement, message: string): void {
  box.textContent = message;
  box.classList.remove('hidden');
}

/**
 * Cause-true planning-failure presentation: guidance naming the ACTUAL
 * server cause (throttle vs budget vs auth vs coverage) plus the server's
 * full evidence message, with an honest per-cause toast. The old behavior
 * told every failure "the API is throttling - retry in a minute" - a lie
 * for budget-exhausted, auth and coverage failures.
 */
function showPlanningError(box: HTMLElement, err: unknown, fallback: string): void {
  const message = err instanceof Error ? err.message : fallback;
  const code =
    err instanceof ApiError
      ? err.code
      : err instanceof Error && 'code' in err
        ? String((err as { code: string }).code)
        : undefined;
  const cause = err instanceof ApiError ? err.cause : undefined;
  if (code === 'not_determined') {
    const guidance = planFailureGuidance(cause);
    renderPlanFailure(box, guidance, message);
    toast(guidance.toast, 'warn', 6000);
  } else {
    showError(box, message);
  }
}

/** Structured error box: headline, honest guidance, full server evidence
 *  (coverage counts, attempts, estimate). DOM-built with textContent -
 *  never innerHTML - so server text cannot inject markup. */
function renderPlanFailure(box: HTMLElement, guidance: PlanFailureGuidance, serverMessage: string): void {
  box.replaceChildren();
  const title = document.createElement('p');
  title.className = 'error-title';
  title.textContent = guidance.title;
  const detail = document.createElement('p');
  detail.className = 'error-detail';
  detail.textContent = guidance.detail;
  const raw = document.createElement('p');
  raw.className = 'error-raw';
  raw.textContent = serverMessage;
  box.append(title, detail, raw);
  box.classList.remove('hidden');
  // Keyboard reveal: align the failure to the TOP of the scrollport so
  // a long error is readable from its title down ('start' - 'nearest'
  // left the title pinned at the bottom edge with the details below
  // the fold). The later focus restore uses preventScroll, so this
  // reveal is what the user keeps.
  box.scrollIntoView({ block: 'start' });
}

function hideError(box: HTMLElement): void {
  box.classList.add('hidden');
  box.textContent = '';
}

export function el(html: string): HTMLElement {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
