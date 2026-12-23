/**
 * The garage: tap the car, or its arrows, to change it. The real control is
 * the vehicle list; the drawn cars only choose from it.
 */
import type { VehicleCatalogEntry } from '@indeev/core';
import { carArt } from './pixel/art.js';
import { setRoadsideCar } from './pixel/roadside.js';
import { openPanel, closePanel, togglePanel } from './panels.js';

export interface Garage { refresh: () => void; open: () => void }

export function wireGarage(bay: HTMLElement, select: HTMLSelectElement, catalog: VehicleCatalogEntry[], defaultId: string): Garage {
  const panel = bay.querySelector('.garage') as HTMLElement;
  const tiles = bay.querySelector('.garage-tiles') as HTMLElement;
  const hit = bay.querySelector('.car-hit') as HTMLElement;
  const name = bay.querySelector('.car-name') as HTMLElement;
  const range = bay.querySelector('.car-range') as HTMLElement;
  const idOf = (value: string): string => (value === 'default' ? defaultId : value);

  const refresh = (): void => {
    const id = idOf(select.value);
    const entry = catalog.find((c) => c.id === id);
    setRoadsideCar(id);
    name.textContent = select.value === 'custom' ? 'my own car' : (entry?.model ?? 'Harrier EV');
    tiles.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.value === select.value));
    const input = panel.querySelector<HTMLInputElement>('input[data-real-world]');
    range.hidden = !input;
    if (input) range.textContent = input.value ? `real range ${input.value} km` : select.value === 'default' ? 'set my real range' : 'tell me your real range';
  };

  for (const option of Array.from(select.options)) {
    const id = idOf(option.value);
    const entry = catalog.find((c) => c.id === id);
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.dataset.value = option.value;
    const picture = document.createElement('canvas');
    picture.width = 35;
    picture.height = 18;
    picture.getContext('2d')?.drawImage(carArt(id)[0].canvas(), 0, 0);
    const label = document.createElement('div');
    label.textContent = entry?.model ?? (option.value === 'custom' ? 'my own car' : 'Harrier EV');
    const facts = document.createElement('p');
    facts.textContent = entry ? `${entry.batteryKwh} kWh, claims ${entry.claimedRangeKm} km` : option.value === 'custom' ? 'any ev, your numbers' : '75 kWh';
    label.appendChild(facts);
    tile.append(picture, label);
    tile.addEventListener('click', () => choose(option.value));
    tiles.appendChild(tile);
  }

  const choose = (value: string): void => {
    if (select.value !== value) {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    panel.querySelector<HTMLInputElement>('.garage-facts input')?.focus();
  };
  const turn = (step: number): void => {
    const n = select.options.length;
    select.selectedIndex = (select.selectedIndex + step + n) % n;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  bay.querySelector('.car-prev')?.addEventListener('click', () => turn(-1));
  bay.querySelector('.car-next')?.addEventListener('click', () => turn(1));
  hit.addEventListener('click', () => togglePanel(panel, hit));
  range.addEventListener('click', () => { openPanel(panel, hit); panel.querySelector<HTMLInputElement>('input[data-real-world]')?.focus(); });
  panel.querySelectorAll('.x, .garage-done').forEach((b) => b.addEventListener('click', () => { closePanel(true); refresh(); }));
  panel.addEventListener('input', refresh);
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target as Element).matches('input')) { e.preventDefault(); closePanel(true); }
  });
  select.addEventListener('change', refresh);
  refresh();
  return { refresh, open: () => openPanel(panel, hit) };
}
