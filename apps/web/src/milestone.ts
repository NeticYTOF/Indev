/**
 * The kilometre stone — IndEV's mark, drawn after the white-and-yellow
 * National Highway milestones on Indian roads. No face, no voice: it only
 * ever shows what the app already knows (the destination town, and the
 * route distance once a plan exists). Purely presentational and
 * aria-hidden; the real values stay in the form and results text.
 */

export interface Milestone {
  root: HTMLElement;
  set(next: { town?: string | null; km?: string | null; cap?: string }): void;
}

const EMPTY = '—';
const NO_TOWN = 'WHERE TO?';

/** "Pune, Maharashtra, India" -> "PUNE". Long names are cut at a word. */
export function townLabel(value: string | null | undefined): string | null {
  const first = (value ?? '').split(',')[0]?.trim() ?? '';
  if (!first) return null;
  const upper = first.toUpperCase();
  if (upper.length <= 10) return upper;
  const cut = upper.slice(0, 10);
  const space = cut.lastIndexOf(' ');
  return (space > 3 ? cut.slice(0, space) : cut) + '.';
}

/** "150km" / "1,204 km" -> "150" / "1,204". */
export function kmLabel(text: string | null | undefined): string | null {
  const m = (text ?? '').replace(/\s+/g, ' ').match(/[\d,]+(?:\.\d+)?/);
  return m ? m[0] : null;
}

export function createMilestone(host: HTMLElement, opts: { size?: 'sm' | 'md'; cap?: string } = {}): Milestone {
  const root = document.createElement('div');
  root.className = 'ms ms-' + (opts.size ?? 'md');
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = `
    <div class="ms-cap"><span class="ms-cap-text"></span></div>
    <div class="ms-face">
      <span class="ms-town" data-empty></span>
      <span class="ms-km"><b class="ms-km-num"></b><i>km</i></span>
    </div>
    <div class="ms-plinth"></div>`;
  host.appendChild(root);

  const capEl = root.querySelector('.ms-cap-text') as HTMLElement;
  const townEl = root.querySelector('.ms-town') as HTMLElement;
  const kmEl = root.querySelector('.ms-km-num') as HTMLElement;
  capEl.textContent = opts.cap ?? 'EV';
  townEl.textContent = NO_TOWN;
  kmEl.textContent = EMPTY;

  const swap = (el: HTMLElement, value: string): void => {
    if (el.textContent === value) return;
    el.textContent = value;
    el.classList.remove('ms-flip');
    void el.offsetWidth;
    el.classList.add('ms-flip');
  };

  return {
    root,
    set(next) {
      if (next.cap !== undefined) capEl.textContent = next.cap;
      if (next.town !== undefined) {
        swap(townEl, next.town ?? NO_TOWN);
        townEl.toggleAttribute('data-empty', !next.town);
      }
      if (next.km !== undefined) {
        swap(kmEl, next.km ?? EMPTY);
        root.toggleAttribute('data-has-km', !!next.km);
      }
    },
  };
}
