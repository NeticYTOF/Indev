/**
 * One clock for everything that moves. Drawing happens on every screen refresh;
 * time is counted in beats of 90 ms, so a speed means the same on any screen.
 */
type Beat = (tick: number, passed: number) => void;
const BEAT_MS = 90;
const beats = new Set<Beat>();
let tick = 0;
let last = 0;
let running = false;

let query: MediaQueryList | undefined;
export const still = (): boolean => {
  if (typeof window === 'undefined') return false;
  query ??= window.matchMedia?.('(prefers-reduced-motion: reduce)');
  return query?.matches === true;
};

function frame(now: number): void {
  // After a pause (a hidden tab, a long task) carry on from where it was.
  const passed = Math.min(3, Math.max(0, now - last) / BEAT_MS);
  last = now;
  tick += passed;
  beats.forEach((fn) => fn(tick, passed));
  if (beats.size) requestAnimationFrame(frame); else running = false;
}

/** Calls back on every screen refresh with the time, and the time since last, in beats. */
export function onBeat(beat: Beat): () => void {
  beats.add(beat);
  if (!running) {
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
  return () => beats.delete(beat);
}
