/**
 * IndEV web app entry.
 */
import '@fontsource/jersey-10/400.css';
import '@fontsource-variable/familjen-grotesk/wght.css';
import './styles.css';
import { api } from './api.js';
import { createMap } from './map.js';
import { renderPlanner } from './planner.js';
import { renderTripsDrawer, hideTripsDrawer } from './trips.js';
import { toast } from './toast.js';
import { installInteractions } from './interactions.js';
import { installEggs } from './eggs.js';
import { installPlaces } from './places.js';
import { closePanel, coverRoad } from './panels.js';
import { startRoadside } from './pixel/roadside.js';

const map = createMap(document.getElementById('map') as HTMLElement);

// A failed health check has to tell the user something: silently swallowing
// it hides a dead server.
void (async () => {
  try {
    await api.health();
  } catch {
    toast('Server status unavailable — the health check failed.', 'warn');
  }
})();

const planner = document.getElementById('planner-panel') as HTMLElement;
const plannerController = renderPlanner(planner, map);
startRoadside(planner);
installInteractions(map);
installPlaces(map, plannerController);
installEggs((line) => toast(line));

const drawer = document.getElementById('trips-drawer') as HTMLElement;
// One paper at a time: going back to a sign puts the saved trips away.
planner.addEventListener('focusin', (e) => {
  if ((e.target as HTMLElement).closest('.search-field') && !drawer.classList.contains('hidden')) hideTripsDrawer(drawer);
});
const tripsButton = document.getElementById('trips-button') as HTMLButtonElement;
tripsButton.addEventListener('click', () => {
  if (drawer.classList.contains('hidden')) {
    closePanel();
    renderTripsDrawer(drawer, map, plannerController.loadSavedRoute);
    drawer.classList.remove('hidden');
    coverRoad();
    tripsButton.setAttribute('aria-expanded', 'true');
    drawer.querySelector<HTMLElement>('[data-close]')?.focus({ preventScroll: true });
  } else {
    // Canonical close: restore focus if the click path lost it to the
    // hide (here focus is already on the owner button - harmless no-op).
    hideTripsDrawer(drawer);
  }
});

// Escape closes whatever is on top: a paper panel first, then the drawer.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || closePanel(true)) return;
  if (!drawer.classList.contains('hidden')) hideTripsDrawer(drawer);
});
