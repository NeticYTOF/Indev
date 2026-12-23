/**
 * Paper panels that open on tap: one at a time, closed by their x, by Escape
 * or by a tap outside.
 */
let open: { panel: HTMLElement; owner: HTMLElement | null } | null = null;

export function closePanel(focusOwner = false): boolean {
  if (!open) return false;
  const { panel, owner } = open;
  open = null;
  panel.classList.remove('is-open');
  owner?.setAttribute('aria-expanded', 'false');
  if (focusOwner && (panel.contains(document.activeElement) || document.activeElement === document.body)) owner?.focus({ preventScroll: true });
  return true;
}

export function openPanel(panel: HTMLElement, owner: HTMLElement | null): void {
  if (open?.panel === panel) return;
  closePanel();
  open = { panel, owner };
  panel.classList.add('is-open');
  owner?.setAttribute('aria-expanded', 'true');
}

export function togglePanel(panel: HTMLElement, owner: HTMLElement): void {
  if (open?.panel === panel) closePanel();
  else openPanel(panel, owner);
}

/** On a phone the saved trips cover the road: nothing under them takes focus. */
export function coverRoad(): void {
  const drawer = document.getElementById('trips-drawer');
  const road = document.getElementById('planner-panel');
  if (drawer && road) road.inert = !drawer.classList.contains('hidden') && window.innerWidth <= 760;
}
window.addEventListener('resize', coverRoad);

document.addEventListener('pointerdown', (e) => {
  const target = e.target as Node;
  if (open && !open.panel.contains(target) && !open.owner?.contains(target)) closePanel();
});
