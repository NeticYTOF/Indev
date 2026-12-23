/** Hidden treats: type "chai" anywhere, or the old cheat code. Pure decoration. */
import { sprite } from './pixel/art.js';
import { onBeat, still } from './pixel/clock.js';

const CUP = sprite(12, 13, (r) => {
  r(3, 0, 1, 2, '#fff3d9'); r(6, 1, 1, 2, '#fff3d9');
  r(1, 4, 8, 7, '#d9663a'); r(2, 11, 6, 1, '#b04a26'); r(9, 5, 2, 1, '#d9663a'); r(10, 6, 1, 3, '#d9663a'); r(9, 9, 2, 1, '#d9663a');
  r(1, 4, 8, 2, '#8a4a22'); r(2, 7, 1, 3, '#f08a5a');
});

let raining = false;
function chaiRain(): void {
  if (raining) return;
  raining = true;
  const sky = document.createElement('canvas');
  sky.className = 'chai-rain';
  sky.setAttribute('aria-hidden', 'true');
  sky.width = Math.ceil(window.innerWidth / 4);
  sky.height = Math.ceil(window.innerHeight / 4);
  document.body.appendChild(sky);
  const g = sky.getContext('2d') as CanvasRenderingContext2D;
  const cups = Array.from({ length: Math.round(sky.width / 7) }, () => ({ x: Math.random() * sky.width, y: -14 - Math.random() * sky.height, v: 5 + Math.random() * 5 }));
  const stop = onBeat((_, passed) => {
    g.clearRect(0, 0, sky.width, sky.height);
    for (const cup of cups) { cup.y += cup.v * passed; g.drawImage(CUP.canvas(), Math.round(cup.x), Math.round(cup.y)); }
    if (cups.some((cup) => cup.y < sky.height)) return;
    stop();
    sky.remove();
    raining = false;
  });
}

const CODE = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];

export function installEggs(say: (line: string) => void): void {
  let typed = '';
  let step = 0;
  window.addEventListener('keydown', (e) => {
    step = e.key === CODE[step] ? step + 1 : e.key === CODE[0] ? 1 : 0;
    if (step === CODE.length) {
      step = 0;
      say(document.documentElement.classList.toggle('disco') ? 'disco highway!' : 'okay, back to normal');
    }
    if (e.key.length !== 1) return;
    typed = (typed + e.key.toLowerCase()).slice(-4);
    if (typed !== 'chai') return;
    say('chai break!');
    if (!still()) chaiRain();
  });
}
