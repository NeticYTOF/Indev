/**
 * The strip of road at the bottom of the page. Before a trip the chosen car
 * waits there; on a trip it drives, and the plan's own chargers pass by at the
 * kilometres where the plan stops.
 */
import { AUTO, C, POST, TRUCK, carArt, type Sprite } from './art.js';
import { onBeat, still } from './clock.js';

export interface RoadsideTrip {
  km: number;
  total: number;
  stops: number[];
  moving: boolean;
  charging: boolean;
  from: Sprite;
  to: Sprite;
}

let car = 'tata-harrier-ev-75';
let trip: RoadsideTrip | null = null;
let redraw: (() => void) | null = null;

export function setRoadsideCar(id: string): void { car = id; redraw?.(); }
export function setRoadsideTrip(next: RoadsideTrip | null): void { trip = next; if (still() || !next) redraw?.(); }
export const currentCar = (): string => car;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const hill = (x: number, base: number, amp: number, len: number): number =>
  Math.round(base + Math.sin(x / len) * amp + Math.sin(x / (len * 0.37) + 2) * amp * 0.35);

export function startRoadside(scene: HTMLElement): void {
  const canvas = document.createElement('canvas');
  canvas.className = 'roadside';
  canvas.setAttribute('aria-hidden', 'true');
  scene.prepend(canvas);
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  let tick = 0;
  let sky: HTMLCanvasElement | null = null;
  let size: [number, number] = [scene.clientWidth, scene.clientHeight];
  /** Middle of the parked car, in screen pixels. */
  let bay = 0;
  const measure = (): void => {
    size = [scene.clientWidth, scene.clientHeight];
    const box = scene.querySelector('.car-bay')?.getBoundingClientRect();
    bay = box?.width ? box.left + box.width / 2 : window.innerWidth / 2;
  };

  const draw = (): void => {
    const p = window.innerWidth <= 760 ? 4 : 5;
    const [wide, high] = size;
    const w = Math.ceil(wide / p);
    const h = Math.round(high / p);
    if (!w || !h) return;
    // The art is fat pixels, the canvas is not: things glide between them.
    if (canvas.width !== wide || canvas.height !== high || !sky || sky.width !== w) {
      canvas.width = wide;
      canvas.height = high;
      sky = document.createElement('canvas');
      sky.width = w;
      sky.height = 14;
      const s = sky.getContext('2d') as CanvasRenderingContext2D;
      s.fillStyle = '#fbbd55';
      for (let y = 0; y < 14; y += 1) for (let x = 0; x < w; x += 1) if ((BAYER[(x & 3) + (y & 3) * 4] as number) / 16 > y / 12) s.fillRect(x, y, 1, 1);
    }
    g.setTransform(p, 0, 0, high / h, 0, 0);
    g.imageSmoothingEnabled = false;
    /** To the nearest screen pixel. */
    const fine = (v: number): number => Math.round(v * p) / p;
    const step = Math.floor(tick);
    const t = trip;
    const cam = t ? t.km * 3 : 0;
    const road = h - (t ? 23 : 18);
    const put = (art: Sprite, x: number, y: number, flip = false): void => {
      if (x < -art.width - 2 || x > w + 2) return;
      if (!flip) { g.drawImage(art.canvas(), x, y); return; }
      g.save();
      g.translate(x + art.width, y);
      g.scale(-1, 1);
      g.drawImage(art.canvas(), 0, 0);
      g.restore();
    };
    g.fillStyle = C.sky;
    g.fillRect(0, 0, w, h);
    g.drawImage(sky, 0, 0);
    for (const [color, base, amp, len, speed] of [[C.h1, road - 27, 6, 38, 0.08], [C.h2, road - 15, 5, 27, 0.18], [C.h3, road - 6, 3.5, 19, 0.35]] as const) {
      g.fillStyle = color;
      const from = Math.floor((cam * speed) / 2) * 2;
      const shift = fine(cam * speed - from);
      for (let x = 0; x < w + 2; x += 2) {
        const y = hill(x + from, base, amp, len);
        g.fillRect(x - shift, y, 2, road - y);
      }
    }
    // Wind turbines, always turning.
    const gap = t ? 96 : Math.max(90, w / 3.4);
    for (let i = -1; i < w / gap + 1; i += 1) {
      const x = fine(i * gap + 60 - ((cam * 0.6) % gap));
      const top = road - 44;
      g.fillStyle = t ? '#fbd28e' : C.cream;
      g.fillRect(x, top, 2, 44);
      for (let k = 0; k < 3; k += 1) {
        const a = tick * 0.09 + i + k * 2.094;
        for (let r = 2; r < 17; r += 1) g.fillRect(x + Math.round(Math.cos(a) * r), top + Math.round(Math.sin(a) * r), r < 9 ? 2 : 1, 1);
      }
    }
    g.fillStyle = C.cream;
    g.fillRect(0, road, w, 1);
    g.fillStyle = C.road;
    g.fillRect(0, road + 1, w, h);
    g.fillStyle = '#ffcf73';
    for (let x = -fine(cam % 14); x < w; x += 14) g.fillRect(x, road + (t ? 8 : 9), 7, 1);

    const art = carArt(car);
    if (t) {
      const cx = Math.round(w * 0.42);
      const at = (km: number): number => fine(cx + (km - t.km) * 3);
      if (!still()) put(TRUCK, fine(w + 80 - ((tick * 1.6) % (w * 2.6))), road - 18, true);
      for (const km of t.stops) put(POST, at(km) - 6, road - 19);
      put(t.from, at(0) - 28, road - t.from.height);
      put(t.to, at(t.total) + 8, road - t.to.height);
      put(art[t.moving ? ((step & 1) as 0 | 1) : 0], cx - 17, road - 1 + (t.moving && step % 6 === 0 ? -1 : 0));
      if (t.charging) {
        g.fillStyle = C.bolt;
        g.fillRect(cx + 12, road - 4 - (step % 6), 2, 2);
        g.fillRect(cx + 15, road - 2 - (step % 5), 2, 2);
      }
      return;
    }
    const cx = fine(bay / p);
    if (!still()) put(AUTO, fine((tick * 1.1) % (w + 420)) - 60, road - 14);
    put(art[0], cx - 17, road - 7);
  };

  redraw = () => { measure(); draw(); };
  onBeat((n) => {
    if (still()) return;
    // The waiting car can be moved by the layout around it.
    if (!trip && Math.floor(n / 5) !== Math.floor(tick / 5)) measure();
    tick = n;
    draw();
  });
  new ResizeObserver(redraw).observe(scene);
  redraw();
}
