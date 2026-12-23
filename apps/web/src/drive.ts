/**
 * The drive: the car goes down the planned road, stops at every planned
 * charger and fills up by the planned amount. One position drives the map, the
 * roadside, the track at the bottom and the battery chart.
 */
import { cumulativeKm } from './leg-distance.js';
import { minutesAtKm, socAtKm, batteryColor, type DriveProfile } from './drive-profile.js';
import { formatDuration } from './format.js';
import { placeArt } from './pixel/art.js';
import { onBeat, still } from './pixel/clock.js';
import { setRoadsideCar, setRoadsideTrip, currentCar } from './pixel/roadside.js';
import type { World } from './pixel/world.js';

type Point = [number, number];
interface Place { lat: number; lon: number; label: string }

export interface DriveOptions {
  world: World;
  trip: { geometry: Point[]; origin: Place; destination: Place; stops: Place[] };
  profile: DriveProfile | null;
  km: number | null;
  car: string;
  onStop?: ((index: number) => void) | undefined;
}

const HOLD_BEATS = 18;
const DRIVE_BEATS = 330;

type Listener = (km: number) => void;
const listeners = new Set<Listener>();
let active: Drive | null = null;

/** Follow the car from elsewhere on the page. Returns an unsubscribe. */
export function onDrive(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Move the car to a kilometre. False when no drive is on the map. */
export function scrubDrive(km: number): boolean {
  if (!active) return false;
  active.seek(km);
  return true;
}

/** Long roads carry thousands of points; the pixels need a few hundred. */
function thin(line: Point[]): Point[] {
  const step = Math.max(1, Math.floor(line.length / 700));
  return line.filter((_, i) => i % step === 0 || i === line.length - 1);
}

export class Drive {
  private readonly line: Point[];
  private readonly at: number[];
  private readonly total: number;
  /** Kilometre of every stop, or null when the plan does not say. */
  private readonly stops: number[];
  private readonly charges: Array<{ arrive: number; leave: number }>;
  private readonly root: HTMLElement;
  private readonly release: () => void;
  private waitingCar = currentCar();
  private km = 0;
  private next = 0;
  private hold = 0;
  private playing = !still();

  constructor(private readonly o: DriveOptions) {
    this.line = thin(o.trip.geometry);
    const real = cumulativeKm(o.trip.geometry);
    const step = Math.max(1, Math.floor(o.trip.geometry.length / 700));
    const kept = real.filter((_, i) => i % step === 0 || i === real.length - 1);
    const drawn = Math.max(0.001, kept[kept.length - 1] ?? 0.001);
    this.total = o.profile?.totalKm ?? (o.km && o.km > 0 ? o.km : drawn);
    this.at = kept.map((v) => (v / drawn) * this.total);
    const points = o.profile?.points ?? [];
    const arrivals = points.filter((p) => p.kind === 'arrive');
    this.stops = arrivals.map((p) => p.km);
    this.charges = arrivals.map((p) => ({ arrive: p.soc, leave: points[points.indexOf(p) + 1]?.soc ?? p.soc }));
    this.showRoad();
    this.root = this.build();
    this.release = onBeat((_, passed) => this.beat(passed));
    active = this;
    this.paint();
  }

  destroy(): void {
    if (active === this) active = null;
    this.release();
    this.root.remove();
    this.o.world.setCar(null);
    this.o.world.setRoute(null);
    setRoadsideTrip(null);
    setRoadsideCar(this.waitingCar);
  }

  private showRoad(): void {
    const { profile, world, trip, car } = this.o;
    world.setRoute({ line: this.line, km: this.at, color: (km) => (profile ? batteryColor(socAtKm(profile, km)) : '#e2402f') }, trip.stops);
    setRoadsideCar(car);
  }

  suspend(): void {
    this.playing = false;
    this.root.hidden = true;
    this.o.world.setCar(null);
    this.o.world.setRoute(null);
    setRoadsideTrip(null);
    setRoadsideCar(this.waitingCar);
  }

  resume(): void {
    this.waitingCar = currentCar();
    this.root.hidden = false;
    this.showRoad();
    this.paint();
  }

  seek(km: number): void {
    this.playing = false;
    this.hold = 0;
    this.km = Math.min(this.total, Math.max(0, km));
    this.next = this.stops.filter((s) => s <= this.km).length;
    this.paint();
  }

  goToStop(index: number): void {
    const km = this.stops[index];
    if (km != null) this.seek(km);
  }

  private toggle(): void {
    if (this.km >= this.total) { this.km = 0; this.next = 0; }
    this.playing = !this.playing;
    this.paint();
  }

  /** Straight to the finished trip. */
  private skip(): void {
    this.seek(this.total);
    this.o.world.finishRoute();
    (this.root.querySelector('.drive-play') as HTMLElement).focus({ preventScroll: true });
  }

  private beat(passed: number): void {
    if (!this.playing) return;
    if (this.hold > 0) this.hold = Math.max(0, this.hold - passed);
    else {
      const to = this.km + (this.total / DRIVE_BEATS) * passed;
      const stop = this.stops[this.next];
      if (stop != null && to >= stop) {
        this.km = stop;
        this.hold = HOLD_BEATS;
        this.next += 1;
      } else this.km = Math.min(this.total, to);
      if (this.km >= this.total) this.playing = false;
    }
    this.paint();
  }

  private where(): [number, number, boolean] {
    let i = 1;
    while (i < this.at.length - 1 && (this.at[i] as number) < this.km) i += 1;
    const [a, b] = [this.line[i - 1] as Point, this.line[i] as Point];
    const [from, to] = [this.at[i - 1] as number, this.at[i] as number];
    const f = to > from ? (this.km - from) / (to - from) : 0;
    const ahead = this.line[Math.min(i + 12, this.line.length - 1)] as Point;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, ahead[0] < a[0]];
  }

  private soc(): number | null {
    if (!this.o.profile) return null;
    const charge = this.hold > 0 ? this.charges[this.next - 1] : null;
    if (charge) return charge.leave - ((charge.leave - charge.arrive) * this.hold) / HOLD_BEATS;
    const parked = this.stops.indexOf(this.km);
    if (parked >= 0) return this.charges[parked]?.leave ?? null;
    return socAtKm(this.o.profile, this.km);
  }

  private build(): HTMLElement {
    const root = document.createElement('section');
    root.className = 'drive';
    root.setAttribute('aria-label', 'Drive preview');
    root.innerHTML = '<div class="drive-now"><b class="drive-soc"></b><span class="drive-where"></span></div>'
      + '<button type="button" class="b drive-play"></button><button type="button" class="drive-skip" aria-label="Skip the animation">skip &gt;&gt;</button>'
      + `<div class="drive-track"><div class="drive-fill" aria-hidden="true"></div><div class="drive-knob" aria-hidden="true"></div>
        <input class="drive-range" type="range" min="0" max="${Math.max(1, Math.round(this.total))}" step="1" aria-label="Position along the route" /></div>`;
    const track = root.querySelector('.drive-track') as HTMLElement;
    this.stops.forEach((km, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'drive-stop';
      dot.textContent = String(i + 1);
      dot.style.left = `${(km / this.total) * 100}%`;
      dot.setAttribute('aria-label', `Go to charging stop ${i + 1}`);
      dot.addEventListener('click', () => { this.seek(km); this.o.onStop?.(i); });
      track.appendChild(dot);
    });
    const range = root.querySelector('.drive-range') as HTMLInputElement;
    range.addEventListener('input', () => this.seek(Math.min(Number(range.value), this.total)));
    (root.querySelector('.drive-play') as HTMLElement).addEventListener('click', () => this.toggle());
    (root.querySelector('.drive-skip') as HTMLElement).addEventListener('click', () => this.skip());
    document.getElementById('planner-panel')?.appendChild(root);
    return root;
  }

  private paint(): void {
    const { o, km, total } = this;
    const soc = this.soc();
    const moving = this.playing && this.hold === 0;
    const [lon, lat, flip] = this.where();
    o.world.setCar({ id: o.car, lon, lat, flip, moving, km });
    setRoadsideTrip({ km, total, stops: this.stops, moving, charging: this.hold > 0, from: placeArt(o.trip.origin), to: placeArt(o.trip.destination) });

    const to = o.trip.destination.label.split(',')[0]?.trim() || 'the end';
    const charging = this.hold > 0 ? o.trip.stops[this.next - 1]?.label : null;
    const stop = this.stops[this.next];
    const text = charging ? `charging at ${charging}`
      : km >= total ? `made it to ${to}!`
        : stop != null ? `${Math.round(stop - km)} km to the next charge` : `${Math.round(total - km)} km to ${to}`;
    const min = o.profile ? minutesAtKm(o.profile, km) : null;
    const q = (s: string): HTMLElement => this.root.querySelector(s) as HTMLElement;
    // Runs on every screen refresh: words are only touched when they change.
    const write = (s: string, words: string): void => { const node = q(s); if (node.textContent !== words) node.textContent = words; };
    write('.drive-soc', soc == null ? 'battery not saved' : `${Math.round(soc)}%`);
    write('.drive-where', text);
    const at = `${(km / total) * 100}%`;
    q('.drive-fill').style.width = at;
    q('.drive-knob').style.left = at;
    const range = q('.drive-range') as HTMLInputElement;
    range.value = String(Math.round(km));
    const spoken = `${Math.round(km)} km${min == null ? '' : `, ${formatDuration(Math.round(min))} in`}, ${soc == null ? 'battery unknown' : `planned battery ${Math.round(soc)}%`}, ${text}`;
    if (range.getAttribute('aria-valuetext') !== spoken) range.setAttribute('aria-valuetext', spoken);
    write('.drive-play', this.playing ? 'pause' : km >= total ? 'again' : 'drive');
    q('.drive-skip').hidden = km >= total;
    this.root.querySelectorAll('.drive-stop').forEach((dot, i) => dot.classList.toggle('done', (this.stops[i] as number) <= km));
    listeners.forEach((fn) => fn(km));
  }
}
