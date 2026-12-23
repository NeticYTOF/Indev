/**
 * The facts behind the drive preview: planned battery at every kilometre and,
 * when the plan has them, the minutes since departure. Built only from plan
 * fields. Anything missing gives null, and nothing is drawn.
 */
import { chargeSeries, type ChargeChartSource, type ChargePoint } from './ui/charge-chart.js';

export interface DriveProfile {
  points: ChargePoint[];
  totalKm: number;
  /** Minutes since departure at known kilometres, or null when unknown. */
  clock: Array<{ km: number; min: number }> | null;
}

function minutes(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function rec(v: unknown): Record<string, unknown> {
  return v != null && typeof v === 'object' ? v as Record<string, unknown> : {};
}

export function driveProfile(plan: unknown): DriveProfile | null {
  const raw = rec(plan);
  const points = chargeSeries(raw as ChargeChartSource);
  if (!points) return null;
  const totalKm = (points[points.length - 1] as ChargePoint).km;
  let clock: DriveProfile['clock'] = [{ km: 0, min: 0 }];
  for (const stop of raw.stops as unknown[]) {
    const s = rec(stop);
    const arrive = minutes(s.arrivalEtaMin);
    const leave = minutes(s.departureEtaMin);
    if (arrive == null || leave == null) { clock = null; break; }
    clock.push({ km: s.chainageKm as number, min: arrive }, { km: s.chainageKm as number, min: leave });
  }
  const end = minutes(rec(raw.totals).totalTimeMin);
  if (clock && end != null) clock.push({ km: totalKm, min: end });
  else clock = null;
  if (clock?.some((c, i) => i > 0 && c.min < (clock as Array<{ min: number }>)[i - 1]!.min)) clock = null;
  return { points, totalKm, clock };
}

function between<T extends { km: number }>(list: readonly T[], km: number, value: (item: T) => number): number {
  let i = 1;
  while (i < list.length - 1 && (list[i] as T).km < km) i += 1;
  const a = list[i - 1] as T;
  const b = list[i] as T;
  const f = b.km > a.km ? Math.min(1, Math.max(0, (km - a.km) / (b.km - a.km))) : 0;
  return value(a) + (value(b) - value(a)) * f;
}

/** Planned battery % at a kilometre. Exactly at a stop this is the arrival level. */
export function socAtKm(profile: DriveProfile, km: number): number {
  return between(profile.points, km, (p) => p.soc);
}

/** Minutes since departure at a kilometre, or null when the plan has no times. */
export function minutesAtKm(profile: DriveProfile, km: number): number | null {
  return profile.clock ? between(profile.clock, km, (p) => p.min) : null;
}

/** The three battery bands, shared by the road, the battery and the chart. */
export const BANDS: ReadonlyArray<readonly [from: number, color: string]> = [
  [50, '#4bb35f'], [20, '#f7a93b'], [0, '#e2402f'],
];

export function batteryColor(soc: number): string {
  return (BANDS.find(([from]) => soc >= from) ?? BANDS[BANDS.length - 1]!)[1];
}
