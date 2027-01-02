// Veľkosť písma v ovládaní – pre každý telefón/tablet zvlášť (localStorage), TV sa nemení.
// Mení sa základná veľkosť písma stránky (rem), takže sa zväčší text aj tlačidlá.
import { useSyncExternalStore } from 'react';

const KEY = 'laudate.uiScale';
export const UI_SCALES = [
  { value: 0.9, label: 'Menšie' },
  { value: 1, label: 'Normálne' },
  { value: 1.1, label: 'Väčšie' },
  { value: 1.2, label: 'Najväčšie' },
];
const listeners = new Set();

export function getUiScale() {
  try {
    const v = Number(localStorage.getItem(KEY));
    return UI_SCALES.some((s) => s.value === v) ? v : 1;
  } catch {
    return 1;
  }
}

export function applyUiScale(scale = getUiScale()) {
  document.documentElement.style.fontSize = scale === 1 ? '' : `${scale * 100}%`;
}

export function setUiScale(scale) {
  try { localStorage.setItem(KEY, String(scale)); } catch { /* súkromný režim */ }
  applyUiScale(scale);
  listeners.forEach((l) => l());
}

export function useUiScale() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, getUiScale);
}
