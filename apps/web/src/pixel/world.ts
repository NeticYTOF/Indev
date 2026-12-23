/**
 * The pixel map. MapLibre draws the real world in four flat key colours on a
 * tiny, invisible canvas; every pixel of it is then repainted here as grass,
 * desert, forest, road or sea, with scenery and the trip on top.
 *
 * Nothing on the ground is invented: the coast, the forests and the highways
 * are OpenStreetMap's. The little trees, cows and hills are decoration.
 */
import * as maplibregl from 'maplibre-gl';
import { C, CACTUS, COW, HILL, PALM, PEAK, TREE, carArt, sprite, type Sprite } from './art.js';
import { onBeat, still } from './clock.js';

/** Screen pixels per map pixel. */
export const S = 3;

/** Key colours: green land, blue water, pink forest, red highway. */
export const KEY_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: { world: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': '#00ff00' } },
    { id: 'forest', type: 'fill', source: 'world', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'forest']]], paint: { 'fill-color': '#ff00ff', 'fill-antialias': false } },
    { id: 'water', type: 'fill', source: 'world', 'source-layer': 'water', paint: { 'fill-color': '#0000ff', 'fill-antialias': false } },
    { id: 'roads', type: 'line', source: 'world', 'source-layer': 'transportation', minzoom: 5, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk']]], paint: { 'line-color': '#ff0000', 'line-width': S * 1.4 } },
    { id: 'streets', type: 'line', source: 'world', 'source-layer': 'transportation', minzoom: 9, filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary']]], paint: { 'line-color': '#ff0000', 'line-width': S } },
    // Drawn invisibly so the names of towns are loaded for the tappable labels.
    { id: 'towns', type: 'circle', source: 'world', 'source-layer': 'place', minzoom: 5, filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village']]], paint: { 'circle-radius': 1, 'circle-opacity': 0 } },
  ],
};

export interface Spot { sprite: Sprite; lat: number; lon: number }
export interface WorldRoute {
  line: Array<[number, number]>;
  /** Kilometres at every point of the line. */
  km: number[];
  /** Colour of the road at a kilometre. */
  color: (km: number) => string;
}
export interface WorldCar { id: string; lon: number; lat: number; flip: boolean; moving: boolean; km: number }

/** The map as it was when a picture of it was taken: world pixels at the window's corner. */
interface Look { size: number; left: number; top: number }

const hash = (x: number, y: number): number => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Speckle and gentle waves, worked out once: the ground is redrawn as the map moves. */
const SPECKLE = Float32Array.from({ length: 65536 }, (_, i) => hash(i & 255, i >> 8));
const WAVE = Float32Array.from({ length: 1024 }, (_, i) => Math.sin((i / 1024) * Math.PI * 2));
const wave = (a: number): number => WAVE[(a * 162.97466) & 1023] as number;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => v / 16);
const rgb = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  // ImageData is read as little-endian ABGR words.
  return (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
};
const K = {
  grass: rgb('#a5cd62'), grass2: rgb('#96c156'), tuft: rgb('#76a645'), desert: rgb('#f5cf75'), desert2: rgb('#ecc062'),
  forest: rgb('#5fa651'), forest2: rgb('#4b9148'), sea: rgb('#3a9fc4'), sea2: rgb('#3291b8'), wave: rgb('#8fd4e4'),
  foam: rgb('#d8f3ee'), sand: rgb('#fbe7a8'), road: rgb('#d9a65c'),
};

const SCENERY: Array<[Sprite, Array<[number, number]>]> = [
  [PEAK, [[34.2, 77], [33.2, 76.2], [32.6, 78], [31.6, 78.6], [30.7, 79.6], [29.7, 81], [29, 82.6], [28.4, 84.2], [28.1, 86], [27.8, 88], [28.2, 90], [28.4, 92], [29, 94.2], [35, 75.4]]],
  [HILL, [[17.4, 73.9], [14.6, 75], [13.2, 75.4], [11.4, 76.6], [10.1, 77.2], [20.2, 74], [24.7, 73.4], [25.8, 73.9], [22.4, 78.3], [18.4, 82.6], [25.6, 91.6]]],
  [CACTUS, [[27.6, 71.4], [26.5, 70.8], [28.1, 73], [25.5, 71.6], [27, 73.2], [24.1, 70.4]]],
  [PALM, [[8.8, 77], [11.2, 75.8], [14.4, 74.6], [17, 73.4], [10.8, 79.6], [15.8, 80.2], [19.9, 86], [11.7, 92.7], [8.6, 81]]],
  [TREE, [[21.9, 81.4], [20.6, 82.6], [19.2, 80.6], [23.4, 81.2], [24.2, 79.6], [22.8, 84.6], [12.4, 76], [14.2, 78.6], [26.6, 93.4], [27.4, 79.6], [21.4, 76.8], [16.6, 76.2], [25.4, 85], [19.8, 77], [29.4, 78.6], [24.9, 87.4], [11.2, 78.4], [22.6, 74.6]]],
  [COW, [[26.2, 82.6], [16.4, 78], [21.9, 71.4], [29.3, 75.6], [18.9, 75.8], [24.9, 77.5]]],
];
const CHARGER = sprite(9, 13, (r) => { r(1, 0, 7, 9, C.cream); r(2, 1, 5, 7, C.green); r(5, 2, 1, 2, C.bolt); r(3, 4, 3, 1, C.bolt); r(3, 5, 1, 2, C.bolt); r(4, 9, 1, 4, C.cream); });

const REVEAL_BEATS = 24;

export class World {
  private readonly canvas = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  /** The ground alone, one pixel per map pixel; only redrawn when it changes. */
  private readonly ground = document.createElement('canvas');
  private readonly soil: CanvasRenderingContext2D;
  private kind = new Uint8Array(0);
  private dry = new Float32Array(0);
  private image: ImageData | null = null;
  private words = new Uint32Array(0);
  private w = 0;
  private h = 0;
  private readonly gl: WebGL2RenderingContext;
  private look: Look = { size: 1, left: 0, top: 0 };
  /** The camera the ground was drawn for; it lags the map by a frame or two. */
  private seen: Look = this.look;
  private pixels = new Uint8Array(0);
  /** A picture the graphics card is still handing over. */
  private photo: { buffer: WebGLBuffer; done: WebGLSync; w: number; h: number; look: Look } | null = null;
  private retake = false;
  /** How far the drawing grid sits from the window's own, in map pixels. */
  private fx = 0;
  private fy = 0;
  /** Sea pixels that can glint: position and when. */
  private glints: number[] = [];
  private glint = -1;
  private tick = 0;
  private spots: Spot[] = [];
  private stops: Spot[] = [];
  private route: WorldRoute | null = null;
  /** The visible road as map pixels: x, y, km, repeated. */
  private path: number[] = [];
  private revealed = 1;
  private hop: [Spot, Spot] | null = null;
  private car: WorldCar | null = null;

  constructor(private readonly map: maplibregl.Map) {
    this.canvas.className = 'pixel-map';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.g = this.canvas.getContext('2d') as CanvasRenderingContext2D;
    this.soil = this.ground.getContext('2d') as CanvasRenderingContext2D;
    map.getCanvas().after(this.canvas);
    this.gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
    map.on('render', () => { this.look = this.camera(); this.project(); this.shoot(); if (still()) this.paint(); });
    onBeat((tick, passed) => { const fresh = this.develop(); if (still()) { if (fresh) this.paint(); return; } this.tick = tick; this.revealed = Math.min(1, this.revealed + passed / REVEAL_BEATS); this.paint(); });
  }

  setSpots(spots: Spot[]): void { this.spots = spots; this.refresh(); }
  setHop(from: Spot | null, to: Spot | null): void { this.hop = from && to ? [from, to] : null; this.refresh(); }
  setCar(car: WorldCar | null): void { this.car = car; this.refresh(); }
  setRoute(route: WorldRoute | null, stops: Array<{ lat: number; lon: number }> = []): void {
    this.route = route;
    this.stops = stops.map((s) => ({ ...s, sprite: CHARGER }));
    this.hop = null;
    this.revealed = still() ? 1 : 0;
    this.project();
    this.refresh();
  }

  /** The whole road at once, when the drive is skipped. */
  finishRoute(): void { this.revealed = 1; this.refresh(); }

  private refresh(): void { if (still()) this.paint(); }

  /** On the drawing grid, which moves with the ground. */
  private exact(lat: number, lon: number): [number, number] {
    const p = this.map.project([lon, lat]);
    return [p.x / S + this.fx, p.y / S + this.fy];
  }

  private at(lat: number, lon: number): [number, number] {
    const [x, y] = this.exact(lat, lon);
    return [Math.round(x), Math.round(y)];
  }

  private camera(): Look {
    const size = (512 * 2 ** this.map.getZoom()) / S;
    const m = maplibregl.MercatorCoordinate.fromLngLat(this.map.getCenter());
    const gl = this.map.getCanvas();
    const look = { size, left: m.x * size - gl.width / 2, top: m.y * size - gl.height / 2 };
    this.fx = look.left - Math.round(look.left);
    this.fy = look.top - Math.round(look.top);
    return look;
  }

  /** Asks the graphics card for the map without waiting for it: waiting is what makes a map stutter. */
  private shoot(): void {
    if (this.photo) { this.retake = true; return; }
    const { gl } = this;
    const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const buffer = gl.createBuffer();
    if (!w || !h || !buffer) return;
    const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (done) this.photo = { buffer, done, w, h, look: this.look };
  }

  /** Turns a picture that has arrived into ground. */
  private develop(): boolean {
    const { gl, photo } = this;
    if (!photo) return false;
    if (gl.isContextLost()) { this.photo = null; return false; }
    if (gl.getSyncParameter(photo.done, gl.SYNC_STATUS) !== gl.SIGNALED) return false;
    this.photo = null;
    const { w, h } = photo;
    this.resize(w, h);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, photo.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixels);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(photo.buffer);
    gl.deleteSync(photo.done);
    const { pixels, kind } = this;
    // The card hands rows over from the bottom up.
    for (let y = 0, i = 0; y < h; y += 1) {
      for (let x = 0, j = (h - 1 - y) * w * 4; x < w; x += 1, i += 1, j += 4) {
        const r = pixels[j] as number;
        const b = pixels[j + 2] as number;
        kind[i] = b > 140 && r < 120 ? 1 : r > 150 && b > 150 ? 2 : r > 110 && b < 110 ? 3 : 0;
      }
    }
    this.seen = photo.look;
    this.till();
    if (this.retake) { this.retake = false; this.shoot(); }
    return true;
  }

  private resize(w: number, h: number): void {
    if (w === this.w && h === this.h && this.image) return;
    this.w = w;
    this.h = h;
    this.ground.width = w;
    this.ground.height = h;
    this.canvas.width = w * S;
    this.canvas.height = h * S;
    this.image = this.soil.createImageData(w, h);
    this.words = new Uint32Array(this.image.data.buffer);
    this.kind = new Uint8Array(w * h);
    this.pixels = new Uint8Array(w * h * 4);
    this.dry = new Float32Array(w + h);
    this.project();
  }

  private project(): void {
    this.path = [];
    const route = this.route;
    if (!route || !this.w) return;
    let last: [number, number] | null = null;
    const inside = (x: number, y: number): boolean => x > -4 && y > -4 && x < this.w + 4 && y < this.h + 4;
    route.line.forEach(([lon, lat], i) => {
      const [x, y] = this.at(lat, lon);
      if (last) {
        const n = Math.max(Math.abs(x - last[0]), Math.abs(y - last[1]));
        const [from, to] = [route.km[i - 1] as number, route.km[i] as number];
        // Deep zoom can put one straight piece far outside the window.
        if (n < 4000) for (let k = 0; k <= n; k += 1) {
          const t = n ? k / n : 0;
          const px = Math.round(last[0] + (x - last[0]) * t);
          const py = Math.round(last[1] + (y - last[1]) * t);
          if (inside(px, py)) this.path.push(px, py, from + (to - from) * t);
        }
      }
      last = [x, y];
    });
  }

  /** Works out the colour of every ground pixel. Only after the map moved. */
  private till(): void {
    const { w, h, kind, words, dry, glints } = this;
    const { size, left, top } = this.seen;
    const ox = Math.round(left);
    const oy = Math.round(top);
    // How deep into the Thar a column and a row are.
    for (let x = 0; x < w; x += 1) dry[x] = ((((ox + x) / size) * 360 - 180 - 71.4) / 3.9) ** 2;
    for (let y = 0; y < h; y += 1) {
      const v = Math.PI * (1 - (2 * (oy + y)) / size);
      dry[w + y] = (((Math.atan(Math.sinh(v)) * 180) / Math.PI - 26.9) / 2.9) ** 2;
    }
    glints.length = 0;
    this.glint = -1;
    for (let y = 0, i = 0; y < h; y += 1) {
      const wy = oy + y;
      const dy = dry[w + y] as number;
      const bend = Math.sin(wy / 14) * 1.7;
      const row = wy / 16;
      const grain = (wy & 255) << 8;
      const ripple = ((wy >> 1) & 255) << 8;
      const swell = wy % 6 === 0;
      const weave = (wy & 3) * 4;
      for (let x = 0; x < w; x += 1, i += 1) {
        const wx = ox + x;
        const k = kind[i];
        const sea = k === 1;
        const shore = (x > 0 && (kind[i - 1] === 1) !== sea) || (x < w - 1 && (kind[i + 1] === 1) !== sea)
          || (y > 0 && (kind[i - w] === 1) !== sea) || (y < h - 1 && (kind[i + w] === 1) !== sea);
        let c: number;
        if (sea) {
          c = shore ? K.foam : swell && (SPECKLE[grain | ((wx >> 3) & 255)] as number) > 0.55 ? K.sea2 : K.sea;
          if (!shore) {
            const n = SPECKLE[ripple | ((wx >> 2) & 255)] as number;
            if (n > 0.985) glints.push(i, (n * 4000) | 0, c);
          }
        } else if (shore) c = K.sand;
        else if (k === 3) c = K.road;
        else {
          const dither = BAYER[(wx & 3) + weave] as number;
          const n = SPECKLE[grain | (wx & 255)] as number;
          c = (dry[x] as number) + dy + dither * 0.55 < 1.1 ? (n > 0.95 ? K.desert2 : K.desert)
            : k === 2 ? ((wx + wy) & 1 && n > 0.4 ? K.forest2 : K.forest)
              : n > 0.975 ? K.tuft
                : wave(wx / 19 + bend) + wave(row + wx / 41) > 0.5 + dither ? K.grass2 : K.grass;
        }
        words[i] = c;
      }
    }
  }

  /** The glints on the sea change about three times a second. */
  private shine(): void {
    const f = Math.floor(this.tick / 4);
    if (f === this.glint || !this.image) return;
    this.glint = f;
    const { glints, words } = this;
    for (let i = 0; i < glints.length; i += 3) words[glints[i] as number] = (f + (glints[i + 1] as number)) % 9 < 4 ? K.wave : glints[i + 2] as number;
    this.soil.putImageData(this.image, 0, 0);
  }

  private paint(): void {
    const { w, h, g } = this;
    if (!this.image || !w) return;
    this.shine();
    g.setTransform(S, 0, 0, S, 0, 0);
    g.imageSmoothingEnabled = false;
    const near = (v: number): number => Math.round(v * S) / S;
    const { look, seen } = this;
    const grow = look.size / seen.size;
    const [gx, gy] = [near(Math.round(seen.left) * grow - look.left), near(Math.round(seen.top) * grow - look.top)];
    // Once square to the window so no edge shows, then where the ground belongs by now.
    if (gx || gy || grow !== 1) g.drawImage(this.ground, 0, 0);
    g.drawImage(this.ground, gx, gy, w * grow, h * grow);
    g.translate(-near(this.fx), -near(this.fy));

    const list: Array<[Sprite, number, number]> = [];
    if (this.map.getZoom() < 7.5) {
      for (const [art, places] of SCENERY) for (const [lat, lon] of places) list.push([art, ...this.at(lat, lon)]);
    }
    for (const s of this.spots) list.push([s.sprite, ...this.at(s.lat, s.lon)]);
    if (this.route) this.drawRoute();
    else if (this.hop) this.drawHop(this.hop);
    if (this.route) for (const s of this.stops) list.push([s.sprite, ...this.at(s.lat, s.lon)]);
    list.sort((a, b) => a[2] - b[2]);
    for (const [art, x, y] of list) {
      if (x > -30 && x < w + 30 && y > -5 && y < h + 30) this.g.drawImage(art.canvas(), x - (art.width >> 1), y - art.height + 1);
    }
    if (this.car && this.route) {
      const [x, y] = this.exact(this.car.lat, this.car.lon).map(near) as [number, number];
      this.g.save();
      this.g.translate(x, y);
      if (this.car.flip) this.g.scale(-1, 1);
      this.g.drawImage(carArt(this.car.id)[2].canvas(), -9, -10 + (this.car.moving && Math.floor(this.tick) % 4 === 0 ? -1 : 0));
      this.g.restore();
    }
  }

  private drawRoute(): void {
    const { g, path, route } = this;
    if (!route) return;
    const end = this.revealed * (route.km[route.km.length - 1] as number);
    const here = this.car?.km ?? Infinity;
    g.fillStyle = C.ink;
    for (let i = 0; i < path.length; i += 3) if ((path[i + 2] as number) <= end) g.fillRect((path[i] as number) - 2, (path[i + 1] as number) - 2, 4, 4);
    for (let i = 0; i < path.length; i += 3) {
      const km = path[i + 2] as number;
      if (km > end) continue;
      // Behind the car the road is solid; ahead of it, dashed.
      g.fillStyle = km <= here || ((i / 3) >> 1) % 3 ? route.color(km) : C.cream;
      g.fillRect((path[i] as number) - 1, (path[i + 1] as number) - 1, 2, 2);
    }
  }

  private drawHop([from, to]: [Spot, Spot]): void {
    const [a, b] = this.at(from.lat, from.lon);
    const [c, d] = this.at(to.lat, to.lon);
    const n = (Math.hypot(c - a, d - b) / 3) | 0;
    this.g.fillStyle = C.maroon;
    for (let i = 1; i < n; i += 1) {
      if ((i + Math.floor(this.tick / 2)) % 3 === 0) continue;
      const t = i / n;
      this.g.fillRect((a + (c - a) * t) | 0, (b + (d - b) * t - Math.sin(t * Math.PI) * n * 0.5) | 0, 2, 2);
    }
  }
}

const worlds = new WeakMap<maplibregl.Map, World>();
export function startWorld(map: maplibregl.Map): void { worlds.set(map, new World(map)); }
/** Missing on a map that was not made by this app, as in the unit tests. */
export const worldOf = (map: maplibregl.Map): World | undefined => worlds.get(map);
