import { describe, expect, it } from 'vitest';
import { chargeSeries } from '../src/ui/charge-chart';

const plan = {
  startSocPct: 90,
  origin: { label: 'Pune' },
  destination: { label: 'Goa' },
  totals: { distanceKm: 450, finalSocPct: 34 },
  stops: [
    { chainageKm: 180, arriveSocPct: 41, leaveSocPct: 80, station: { name: 'Kolhapur Hub' } },
    { chainageKm: 330, arriveSocPct: 38, leaveSocPct: 75, station: { name: 'Belgaum Plaza' } },
  ],
};

describe('chargeSeries', () => {
  it('builds start, a dip and jump per stop, and the destination, from plan facts', () => {
    const s = chargeSeries(plan);
    expect(s).not.toBeNull();
    expect(s!.map((p) => [p.km, p.soc, p.kind])).toEqual([
      [0, 90, 'start'],
      [180, 41, 'arrive'],
      [180, 80, 'leave'],
      [330, 38, 'arrive'],
      [330, 75, 'leave'],
      [450, 34, 'destination'],
    ]);
    expect(s![1]!.label).toBe('Kolhapur Hub');
    expect(s![5]!.label).toBe('Goa');
  });

  it('draws a no-stop route as a single straight run', () => {
    const s = chargeSeries({ ...plan, stops: [] });
    expect(s!.map((p) => p.kind)).toEqual(['start', 'destination']);
  });

  it('refuses to draw when a fact the line needs is missing', () => {
    expect(chargeSeries({ ...plan, startSocPct: undefined })).toBeNull();
    expect(chargeSeries({ ...plan, totals: { distanceKm: 450 } })).toBeNull();
    expect(chargeSeries({ ...plan, totals: { distanceKm: 0, finalSocPct: 30 } })).toBeNull();
    expect(chargeSeries({ ...plan, stops: null })).toBeNull();
    expect(chargeSeries({ ...plan, stops: [{ chainageKm: 100, arriveSocPct: 40 }] })).toBeNull();
  });

  it('refuses out-of-range or out-of-order readings instead of guessing', () => {
    expect(chargeSeries({ ...plan, startSocPct: 120 })).toBeNull();
    expect(chargeSeries({ ...plan, stops: [plan.stops[1], plan.stops[0]] })).toBeNull();
    expect(chargeSeries({ ...plan, stops: [{ ...plan.stops[0], chainageKm: 900 }] })).toBeNull();
    expect(chargeSeries({ ...plan, stops: [{ ...plan.stops[0], arriveSocPct: Number.NaN }] })).toBeNull();
  });
});
