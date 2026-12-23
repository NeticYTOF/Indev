/**
 * A finished plan. The roadside shows the short version: how long, how far,
 * how many charges, what it costs and what is left at the end. The trip book
 * holds everything else: every stop, charger, price, warning and reason.
 */
import * as maplibregl from 'maplibre-gl';
import type { TripPlan } from '@indeev/core';
import { el, escapeHtml } from './planner.js';
import { api } from './api.js';
import { downloadAnimatedExport } from './export.js';
import { downloadJourneyBriefing, renderJourneyBriefingMarkup } from './journey-briefing.js';
import { renderStationEvidencePanel, wireStationEvidence } from './station-evidence-panel.js';
import { safeStationId } from './station-evidence.js';
import { connectorSlug } from '@indeev/core/plug-classifier';
import { buildBook, tripSentence } from './book.js';
import { toast } from './toast.js';
import { storageWarningText, storageWarningElement } from './storage-warning.js';
import { formatReviewCount, formatDuration, formatEta, formatInr, lastUsedLabel, formatDateTime, formatTariff, placeLettering } from './format.js';
import { safeHttpUrl, stationDirectionsUrl, routeDirectionsLinks } from './safe-url.js';
import { renderDecisionExplanation, type DecisionConstraints } from './decision-explanation.js';
import { renderWarningGroupsMarkup } from './warning-presentation.js';
import { formatLegKm, tripLegs, type LegInfo } from './leg-distance.js';
import { closeStopSheet, renderChargerList } from './stop-sheet.js';
import { setTripAside } from './map.js';
import { toggleBook } from './book.js';
import { mountChargeChart, type ChargeChartSource } from './ui/charge-chart.js';

export function renderPlanPanel(
  panel: HTMLElement,
  map: maplibregl.Map,
  plan: TripPlan,
  constraints?: DecisionConstraints,
): void {
  // The compose card stays on top; results render into a section below it.
  let results = panel.querySelector<HTMLElement>('.plan-results');
  if (!results) {
    results = el('<section class="plan-results" aria-label="Trip plan"></section>') as HTMLElement;
    panel.appendChild(results);
  }
  results.innerHTML = '';
  const raw = record(plan) ?? {};
  const rawWarnings = raw.warnings;
  const warnings = Array.isArray(rawWarnings) ? rawWarnings : [];
  const warningsUnavailable = rawWarnings != null && !Array.isArray(rawWarnings);
  const totals = record(raw.totals) ?? {};
  // A missing list is NOT an empty route: it is an incomplete plan.
  const stopsKnown = Array.isArray(raw.stops);
  const stops: readonly unknown[] = stopsKnown ? raw.stops as unknown[] : [];
  const stopCount = stopsKnown ? String(stops.length) : 'Unknown';
  const stopCountLabel = stopsKnown ? `Charging stop${stops.length === 1 ? '' : 's'}` : 'Charging stops';
  const originLabel = safeDisplay(record(raw.origin)?.label);
  const destinationLabel = safeDisplay(record(raw.destination)?.label);
  const vehicle = record(raw.vehicle);
  const vehicleLabel = safeDisplay(vehicle?.label);

  // ---- banners ----
  const banners = el('<div class="banners"></div>');
  if (raw.source === 'synthetic') {
    banners.appendChild(el('<div class="banner banner-synthetic">Mock plan — not live charger data.</div>'));
  }
  if (raw.status === 'degraded') {
    banners.appendChild(el('<div class="banner banner-warn">Coverage incomplete: some route samples or station evidence could not be verified. Treat charger coverage as partial.</div>'));
  }
  if (!stopsKnown) {
    banners.appendChild(el('<div class="banner banner-warn">Charging stop list is Unknown — the itinerary is incomplete; no zero-stop conclusion is implied.</div>'));
  }
  if (banners.childElementCount > 0) results.appendChild(banners);
  const headsUp = el('<div class="book-warnings"></div>');
  if (warningsUnavailable) {
    headsUp.appendChild(el('<div class="banner banner-warn">Plan warnings are unavailable.</div>'));
  }
  const warningMarkup = renderWarningGroupsMarkup(warnings);
  if (warningMarkup) headsUp.appendChild(el(warningMarkup));

  // ---- header ----
  const head = el(`
    <div class="plan-head">
      <div class="plan-route">
        <span class="origin">${originLabel}</span>
        <span class="arrow">→</span>
        <span class="destination">${placeLettering(destinationLabel)}</span>
      </div>
      <div class="plan-vehicle">${vehicleLabel}${safeNumber(vehicle?.realWorldRangeKm) != null ? ` · your real-world range ${safeIntegerText(vehicle?.realWorldRangeKm)} km` : ''}${safeNumber(vehicle?.claimedRangeKm) != null ? ` · ${safeIntegerText(vehicle?.claimedRangeKm)} km claimed` : ''}</div>
    </div>
  `);
  // Search coverage (live plans): how much of the corridor this run checked.
  const search = (raw as { search?: unknown }).search;
  if (search && typeof search === 'object' && !Array.isArray(search)) {
    const sr = search as { mode?: unknown; candidatesFound?: unknown; candidatesChecked?: unknown };
    const found = safeNumber(sr.candidatesFound);
    const checked = safeNumber(sr.candidatesChecked);
    if ((sr.mode === 'smart' || sr.mode === 'thorough') && found != null && checked != null) {
      const chip = el('<p class="search-coverage"></p>');
      chip.dataset.mode = sr.mode;
      chip.textContent = sr.mode === 'smart'
        ? `Smart search · ${Math.round(checked)} of ${Math.round(found)} corridor chargers checked live`
        : `Thorough search · ${checked >= found ? 'all ' : ''}${Math.round(checked)}${checked >= found ? '' : ` of ${Math.round(found)}`} corridor chargers checked live`;
      head.appendChild(chip);
    }
  }

  // ---- hero trip strip ----
  const strip = el(`
    <div class="trip-strip">
      <div class="strip-cell"><span class="strip-num">${escapeHtml(formatDuration(safeNumber(totals.totalTimeMin)))}</span><span class="strip-label">Total time</span></div>
      <div class="strip-cell"><span class="strip-num">${safeIntegerText(raw.routeDistanceKm)}<span class="unit">km</span></span><span class="strip-label">Distance</span></div>
      <div class="strip-cell"><span class="strip-num">${escapeHtml(stopCount)}</span><span class="strip-label">${escapeHtml(stopCountLabel)}</span></div>
      <div class="strip-cell"><span class="strip-num">${escapeHtml(formatDuration(safeNumber(totals.chargeTimeMin)))}</span><span class="strip-label">Charging time</span></div>
      <div class="strip-cell"><span class="strip-num">${safeNumber(totals.estPriceInr) != null ? escapeHtml(formatInr(safeNumber(totals.estPriceInr) as number)) : '—'}</span><span class="strip-label">Est. cost</span></div>
      <div class="strip-cell accent"><span class="strip-num">${safeSocText(totals.finalSocPct)}<span class="unit">%</span></span><span class="strip-label">Arrival charge</span></div>
    </div>
  `);

  // ---- actions ----
  // Waypoint links depend on coordinates only. A caller may label a real
  // coordinate Unknown; that must not suppress a valid route URL. An unreadable
  // stop list suppresses the whole link rather than implying zero waypoints.
  const mapsLinks = !stopsKnown ? null : routeDirectionsLinks(
    coordinatePoint(raw.origin), coordinatePoint(raw.destination),
    stops.map((stop) => coordinatePoint(record(stop)?.station)),
  );
  const mapsMarkup = !mapsLinks ? '<span class="hint">Google Maps directions unavailable</span>'
    : `<div class="maps-links" aria-label="Google Maps route segments">` +
      mapsLinks.map((link) => {
        const placeName = (p: unknown): string | null => {
          const label = (p as { label?: unknown } | null)?.label;
          return typeof label === 'string' && label.trim().length > 0 ? label.trim() : null;
        };
        const from = link.startsAtOrigin ? (placeName(raw.origin) ?? 'Origin') : `charger ${link.firstStop}`;
        const to = link.endsAtDestination ? (placeName(raw.destination) ?? 'destination') : `charger ${link.lastStop}`;
        const range = `${from} → ${to}`;
        const prefix = link.total > 1 ? `Part ${link.part} of ${link.total}: ` : '';
        return `<a class="btn btn-ghost" data-variant="outline" data-gmaps href="${escapeHtml(link.url)}" target="_blank" rel="noreferrer">Google Maps directions — ${escapeHtml(prefix + range)}</a>`;
      }).join('') + '</div>';
  const save = el(`
    <div class="trip-buttons">
      <button type="button" class="b" data-save aria-label="Save this trip">save it</button>
      <button type="button" class="b" data-change>change it</button>
    </div>
  `);
  const actions = el(`
    <div class="plan-actions">
      <button type="button" class="btn" data-export>Animated export</button>
      <button type="button" class="btn" data-itinerary-export>Journey itinerary (HTML)</button>
      <button type="button" class="btn" data-print>Print itinerary</button>
      ${mapsMarkup}
    </div>
  `);

  // ---- battery chart: the planned charge along the route (fact-built) ----
  const chart = document.createElement('section');
  chart.setAttribute('aria-label', 'Battery along the route');
  const charted = mountChargeChart(chart, raw as ChargeChartSource);

  // ---- journey briefing: whole-trip legs, battery profile, itinerary ----
  const briefing = el(renderJourneyBriefingMarkup(raw as unknown as TripPlan,
    { includePlanWarnings: false }));

  // ---- stops timeline ----
  const stopsWrap = el('<div class="stops"></div>');
  if (stopsKnown && stops.length === 0) {
    stopsWrap.appendChild(el('<div class="no-stops">No charging stops needed — the destination is within your charge.</div>'));
  }
  const legs = tripLegs({
    originLabel: record(raw.origin)?.label, destinationLabel: record(raw.destination)?.label,
    stops, totalDistanceKm: totals.distanceKm,
  });
  stops.forEach((stop, i) => {
    stopsWrap.appendChild(renderStopCard(stop, i, legs[i] ?? null));
    const next = legs[i + 1];
    if (next) stopsWrap.appendChild(legConnector(next, i === stops.length - 1));
  });
  const book = buildBook([
    { key: 'trip', tab: 'the trip', parts: [head, strip] },
    { key: 'warnings', tab: 'heads up', parts: headsUp.childElementCount ? [headsUp] : [] },
    { key: 'stops', tab: 'stops', parts: [stopsWrap] },
    { key: 'battery', tab: 'battery', parts: charted ? [chart] : [] },
    { key: 'table', tab: 'timetable', parts: [briefing] },
    { key: 'why', tab: 'why these', parts: Array.isArray(raw.candidates) ? [el(renderDecisionExplanation(plan, constraints))] : [] },
    { key: 'take', tab: 'take it with you', parts: [actions] },
  ]);
  results.append(el(tripSentence({
    totalMin: safeNumber(totals.totalTimeMin), km: safeNonNegative(raw.routeDistanceKm),
    stops: stopsKnown ? stops.length : null, cost: safeNonNegative(totals.estPriceInr), finalSoc: safeSoc(totals.finalSocPct),
  })), save, book);
  results.querySelector('.open-book')?.addEventListener('click', () => toggleBook(results as HTMLElement));
  wirePlanActions(results, save, raw as unknown as TripPlan);
  save.querySelector('[data-change]')?.addEventListener('click', () => {
    panel.classList.add('is-editing');
    closeStopSheet({ restoreFocus: false });
    setTripAside(map, true);
  });
  results.classList.remove('has-open-book');
  // Bind after the cards exist: the shared controller checks ID ownership,
  // guards duplicate clicks, discards detached views and stale responses.
  results.querySelectorAll<HTMLElement>('[data-refresh]:not([disabled])').forEach((btn) => {
    const card = btn.closest<HTMLElement>('.stop-card');
    const stationId = safeStationId(Number(btn.dataset.refresh));
    if (card && stationId != null) wireStationEvidence(card, { buttonSelector: '[data-refresh]', stationId });
  });
}

export function markTripDeleted(id: string): void {
  if (typeof id !== 'string' || !id) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>('.plan-results [data-save][data-saved-trip-id]')) {
    if (button.dataset.savedTripId !== id) continue;
    button.disabled = false;
    button.textContent = button.dataset.unsavedLabel ?? 'save it';
    button.setAttribute('aria-label', 'Save this trip');
    delete button.dataset.savedTripId;
    delete button.dataset.unsavedLabel;
  }
}

function wirePlanActions(actions: HTMLElement, save: HTMLElement, plan: TripPlan): void {
  actions.querySelector('[data-save]')?.addEventListener('click', async () => {
    const btn = actions.querySelector<HTMLButtonElement>('[data-save]');
    if (!btn || btn.disabled) return;
    const originalLabel = btn.textContent ?? 'save it';
    btn.disabled = true;
    try {
      const response = await api.saveTrip(plan);
      const candidateId = record(response)?.trip && record(record(response)?.trip)?.id;
      const savedTripId = typeof candidateId === 'string' && candidateId.trim().length > 0 ? candidateId : null;
      if (!savedTripId) {
        btn.textContent = 'saved?';
        btn.setAttribute('aria-label', 'Save status unknown');
        const banner = storageWarningElement('Save could not be confirmed. Check saved trips before trying again.');
        const controls = el(`<div class="plan-actions"><button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-check-saved>Check saved trips</button><button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-enable-save>Enable save retry</button></div>`);
        controls.querySelector('[data-check-saved]')?.addEventListener('click', () => {
          if (!btn.isConnected) return;
          const owner = document.getElementById('trips-button');
          if (owner && owner.getAttribute('aria-expanded') !== 'true') owner.click();
        });
        controls.querySelector('[data-enable-save]')?.addEventListener('click', () => {
          if (!btn.isConnected) return;
          btn.textContent = originalLabel;
          btn.setAttribute('aria-label', 'Save this trip');
          btn.disabled = false;
          banner.parentElement?.remove();
          btn.focus({ preventScroll: true });
        });
        save.after(el('<div class="save-note"></div>'));
        save.nextElementSibling?.append(banner, controls);
        return;
      }
      if (savedTripId) { btn.dataset.savedTripId = savedTripId; btn.dataset.unsavedLabel = originalLabel; }
      btn.textContent = 'saved!';
      btn.setAttribute('aria-label', 'Saved to your trips');
      const warning = storageWarningText(response);
      if (warning) {
        const note = el('<div class="save-note"></div>');
        note.append(storageWarningElement(`Trip saved. ${warning}`));
        save.after(note);
      }
      toast(warning ? `Trip saved. ${warning}` : 'Trip saved.', warning ? 'warn' : 'info', warning ? 12_000 : 4_200);
    } catch (err) {
      btn.disabled = false;
      if (document.activeElement === document.body) btn.focus({ preventScroll: true });
      // The server's message can carry request data or a credential, so the
      // toast says what happened and what to check, never what the server said.
      toast('Could not save this trip. Check saved trips before trying again.', 'bad');
    }
  });
  actions.querySelector('[data-export]')?.addEventListener('click', () => {
    try {
      downloadAnimatedExport(plan);
      toast('Animated export downloaded.');
    } catch {
      toast('Export failed.', 'bad');
    }
  });
  actions.querySelector('[data-itinerary-export]')?.addEventListener('click', () => {
    try {
      downloadJourneyBriefing(plan);
      toast('Journey itinerary downloaded.');
    } catch {
      toast('Itinerary export failed.', 'bad');
    }
  });
  actions.querySelector('[data-print]')?.addEventListener('click', () => {
    try {
      window.print();
    } catch {
      toast('Print is unavailable in this browser.', 'bad');
    }
  });
}


const SAFE_BRANDS = new Set(['statiq', 'tata', 'bpcl', 'hp', 'other']);

function safeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function coordinatePoint(value: unknown): { lat: unknown; lon: unknown } {
  const point = record(value);
  return { lat: point?.lat, lon: point?.lon };
}

function safeNonNegative(value: unknown): number | null {
  const number = safeNumber(value);
  return number != null && number >= 0 ? number : null;
}

function safeSoc(value: unknown): number | null {
  const number = safeNumber(value);
  return number != null && number >= 0 && number <= 100 ? number : null;
}

function safeDisplay(value: unknown, fallback = 'Unknown'): string {
  return typeof value === 'string' && value.trim().length > 0 ? escapeHtml(value) : fallback;
}

function safeIntegerText(value: unknown): string {
  const number = safeNonNegative(value);
  return number != null ? escapeHtml(String(Math.round(number))) : 'Unknown';
}

function safeSocText(value: unknown): string {
  const number = safeSoc(value);
  return number != null ? escapeHtml(String(Math.round(number))) : 'Unknown';
}

function safeDecimal(value: unknown, digits = 1): string {
  const number = safeNonNegative(value);
  return number != null ? escapeHtml(number.toFixed(digits)) : 'Unknown';
}

function safeTariff(value: unknown): string {
  const number = safeNonNegative(value);
  return number != null ? escapeHtml(formatTariff(number)) : 'Tariff unknown';
}

/** Real-text distance between two consecutive points of the trip. */
function legConnector(leg: LegInfo, final: boolean): HTMLElement {
  const km = leg.km == null ? 'Distance Unknown' : formatLegKm(leg.km);
  return el(`
    <div class="leg-connector${final ? ' is-final' : ''}" data-leg-to="${leg.toIndex}">
      <span class="leg-connector-line" aria-hidden="true"></span>
      <span class="leg-connector-text">${final ? 'Final leg · ' : ''}<strong>${escapeHtml(km)}</strong> to ${escapeHtml(leg.toLabel)}</span>
    </div>`);
}

function legFromText(leg: LegInfo | null): string {
  if (!leg || leg.km == null) return 'Distance from previous stop Unknown';
  return `${formatLegKm(leg.km)} from ${leg.fromLabel}`;
}

function renderStopCard(stop: unknown, index: number, legIn: LegInfo | null = null): HTMLElement {
  const planned = record(stop);
  const s = record(planned?.station) ?? {};
  const inventoryKnown = Array.isArray(s.chargers);
  const chargers = inventoryKnown ? s.chargers as unknown[] : [];
  const stationId = safeStationId(s.stationId);
  const selected = record(planned?.selectedCharger);
  const selectedKw = selected?.kw;
  const selectedId = selected?.chargerId;
  const fetchedAt = typeof s.fetchedAt === 'string' ? s.fetchedAt : null;
  const rating = safeNumber(s.rating);
  const ratingKnown = rating != null && rating >= 0 && rating <= 5;
  const rawBrand = typeof s.brand === 'string' ? s.brand.toLowerCase().trim() : '';
  const brandKnown = SAFE_BRANDS.has(rawBrand);
  const brandKey = brandKnown ? rawBrand : 'other';
  const brandLabel = brandKnown
    ? rawBrand.charAt(0).toUpperCase() + rawBrand.slice(1)
    : 'Unknown';
  const directionsUrl = stationDirectionsUrl(s.lat, s.lon);
  // Station page link: the url arrives from upstream data and is untrusted.
  // Only absolute http/https urls survive the allowlist; anything else
  // renders NO link (honest absence) - html-escaping alone below does not
  // stop scheme abuse (javascript: values carry no html-special chars).
  const stationPageUrl = safeHttpUrl(s.stationUrl);
  const card = el(`
    <article class="stop-card timeline" data-stop-index="${index}">
      <div class="stop-rail" aria-hidden="true">
        <span class="stop-node">${index + 1}</span>
        <span class="node-line"></span>
      </div>
      <div class="stop-main">
        <div class="stop-head">
          <div class="stop-title">
            <span class="stop-name">${safeDisplay(s.name)}</span>
            <span class="stop-brand brand-${escapeHtml(brandKey)}">${escapeHtml(brandLabel)}</span>
          </div>
          <span class="stop-tariff">${safeTariff(planned?.pricePerKwh)}</span>
        </div>
        <div class="stop-leg" data-stop-leg>${escapeHtml(legFromText(legIn))}</div>
        <div class="stop-body">
          <div class="soc-row">
            ${socBar('Arrive', safeSoc(planned?.arriveSocPct))}
            <span class="charge-arrow" title="${safeIntegerText(planned?.chargeKwh)} kWh">${safeIntegerText(planned?.chargeKwh)} kWh</span>
            ${socBar('Leave', safeSoc(planned?.leaveSocPct))}
          </div>
          <div class="stop-stats">
            <span class="stat">Charge ${escapeHtml(formatDuration(safeNonNegative(planned?.chargeTimeMin)))}</span>
            <span class="stat">Arrive at ${escapeHtml(formatEta(safeNonNegative(planned?.arrivalEtaMin)))}</span>
            <span class="stat">Depart at +${escapeHtml(formatEta(safeNonNegative(planned?.departureEtaMin)))}</span>
            <span class="stat">Detour ${safeDecimal(planned?.detourKm)} km</span>
            ${selected && typeof selectedKw === 'number' && Number.isFinite(selectedKw) && selectedKw > 0
              ? `<span class="stat">Selected charger ${safeDisplay(selected.name)} (#${safeIntegerText(selectedId)}) · ${safeDecimal(selectedKw)} kW · ${safeTariff(planned?.pricePerKwh)}</span>`
              : ''}
          </div>
          <div class="stop-meta">
            <span class="meta">${ratingKnown
              ? `★ ${Math.round((rating as number) * 10) / 10} (${formatReviewCount(s.reviewCount)} reviews)`
              : 'No rating'}</span>
            <span class="meta">Last used ${inventoryKnown ? escapeHtml(lastUsedLabel(chargers)) : 'Unknown'}</span>
            <span class="meta">Reliability: unavailable</span>
            <span class="meta fetched">${s.synthetic === true ? 'Sample status generated' : 'Status fetched'} ${escapeHtml(formatDateTime(fetchedAt))}</span>
          </div>
          ${uncertaintyChips(s, inventoryKnown)}
          ${s.synthetic === true ? '<div class="synthetic-flag">Mock station</div>' : ''}
          <div class="stop-chargers">
            <span class="stop-chargers-title">Chargers here</span>
            ${renderChargerList(s, typeof selectedId === 'number' && Number.isSafeInteger(selectedId) ? selectedId : null, { compact: true })}
          </div>
          ${renderStationEvidencePanel({
            plannedStation: s,
            plannedFacts: {
              tariffPerKwh: planned?.pricePerKwh as number | null,
              chargeKwh: planned?.chargeKwh as number | null,
              chargeTimeMin: planned?.chargeTimeMin as number | null,
              arrivalEtaMin: planned?.arrivalEtaMin as number | null,
              departureEtaMin: planned?.departureEtaMin as number | null,
              arriveSocPct: planned?.arriveSocPct as number | null,
              leaveSocPct: planned?.leaveSocPct as number | null,
            },
            includeLinks: false,
          })}
        </div>
      </div>
      <div class="stop-foot">
        <button type="button" class="btn btn-compact" data-variant="secondary" data-size="sm" data-stop-details="${index}">Charger details</button>
        ${directionsUrl ? `<a class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" href="${escapeHtml(directionsUrl)}" target="_blank" rel="noreferrer">Directions</a>` : '<span class="hint">Directions unavailable</span>'}
        ${stationPageUrl ? `<a class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" href="${escapeHtml(stationPageUrl)}" target="_blank" rel="noreferrer">Station page</a>` : ''}
        <button type="button" class="btn btn-compact btn-ghost" data-variant="outline" data-size="sm" data-refresh="${stationId != null ? escapeHtml(String(stationId)) : ''}"${stationId == null ? ' disabled aria-label="Revalidate unavailable — station id Unknown"' : ''}>Revalidate</button>
      </div>
    </article>
  `);
  return card;
}

/** SoC column with an honest tone class (green/amber/red by level). */
function socBar(labelText: string, soc: number | null): string {
  if (soc == null) {
    return `
    <div class="soc-col low">
      <span class="soc-label">${labelText}</span>
      <span class="soc-bar" role="img" aria-label="${labelText} Unknown"></span>
      <span class="soc-value">Unknown</span>
    </div>`;
  }
  const pct = Math.max(0, Math.min(100, soc));
  const tone = soc >= 45 ? '' : soc >= 20 ? ' mid' : ' low';
  return `
    <div class="soc-col${tone}">
      <span class="soc-label">${labelText}</span>
      <div class="soc-bar" role="img" aria-label="${labelText} ${Math.round(soc)}%">
        <span class="soc-fill" style="width:${pct}%"></span>
      </div>
      <span class="soc-value">${Math.round(soc)}%</span>
    </div>`;
}

function uncertaintyChips(station: unknown, inventoryKnown = true): string {
  if (!inventoryKnown) {
    return '<div class="chips"><span class="chip chip-uncertain">Charger inventory Unknown</span></div>';
  }
  const chips: string[] = [];
  const s = record(station) ?? {};
  const chargers = Array.isArray(s.chargers) ? s.chargers as unknown[] : [];
  const plugsOf = (charger: unknown): unknown[] => {
    const c = record(charger);
    return c != null && Array.isArray(c.plugs) ? c.plugs as unknown[] : [];
  };
  const plugsKnown = chargers.every((charger) => Array.isArray(record(charger)?.plugs));
  const faultNoted = chargers.some((ch) => plugsOf(ch).some((p) =>
    record(p)?.faultNote === 'positive_fault_with_available_status'));
  // Status wins for planning, but the conflicting fault note is always shown.
  if (faultNoted) {
    chips.push('<span class="chip chip-warn" title="Statiq shows these plugs as available but also reports a fault. The plan trusts the available status.">Available, but fault reported</span>');
  }
  const anyContradiction = chargers.some((ch) => plugsOf(ch).some((p) =>
    record(p)?.contradiction === true && record(p)?.faultNote === undefined));
  if (anyContradiction) chips.push('<span class="chip chip-uncertain">Status uncertain</span>');
  const faulted = chargers.some((ch) => plugsOf(ch).some((p) => record(p)?.health === 'faulted'));
  if (faulted) chips.push('<span class="chip chip-bad">Some plugs faulted</span>');
  if (!plugsKnown) {
    chips.push('<span class="chip chip-uncertain">Plug inventory Unknown</span>');
  } else {
    const ccs2 = chargers.some((ch) => {
      const charger = record(ch);
      return connectorSlug(typeof charger?.type === 'string' ? charger.type : '') === 'dc' &&
        plugsOf(ch).some((p) => {
          const plug = record(p);
          return connectorSlug(typeof plug?.type === 'string' ? plug.type : '') === 'ccs2';
        });
    });
    if (!ccs2) chips.push('<span class="chip chip-warn">No CCS2 DC found for this car</span>');
  }
  return chips.length > 0 ? `<div class="chips">${chips.join('')}</div>` : '';
}
