import { useEffect, useState } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'devportal.theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function readThemePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

/** Βάζει data-theme="light|dark" στο <html>· «Σύστημα» ακολουθεί τη ρύθμιση του λειτουργικού. */
export function applyTheme(pref: ThemePref = readThemePref()) {
  const dark = pref === 'dark' || (pref === 'system' && media().matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Καλείται μία φορά πριν το render, ώστε να μη φανεί λάθος θέμα. */
export function initTheme() {
  applyTheme();
  media().addEventListener('change', () => {
    if (readThemePref() === 'system') applyTheme('system');
  });
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(readThemePref);
  useEffect(() => {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
    applyTheme(pref);
  }, [pref]);
  return [pref, setPref];
}
