import { Children, Fragment, ReactNode, cloneElement, isValidElement, useSyncExternalStore } from 'react';
import { DE } from './i18n-de';
import { EN } from './i18n-en';
import { ES } from './i18n-es';
import { FR } from './i18n-fr';
import { IT } from './i18n-it';
import { TEXT_INDEX, TEXTS } from './i18n-texts';
import type { TextKey } from './i18n-en';

/**
 * Γλώσσα του portal (EL/EN/IT/DE/FR/ES): κουμπιά και tabs (i18n-en κ.λπ.), κείμενα στις σελίδες προβολής (i18n-texts).
 * Ό,τι έρχεται από το myClaim ή γράφουν οι χρήστες μένει όπως είναι. Στα ελληνικά μένουν ακόμα: οι φόρμες
 * επεξεργασίας, οι ρυθμίσεις, η εισαγωγή και τα σφάλματα του server.
 *
 * Τα κείμενα γράφονται στα ελληνικά στον κώδικα· κάθε άλλη γλώσσα είναι λεξικό από τα ελληνικά.
 * Κείμενο που δεν υπάρχει στο λεξικό (π.χ. όνομα από το myClaim) εμφανίζεται αυτούσιο.
 */
export type Lang = 'el' | 'en' | 'it' | 'de' | 'fr' | 'es';

/** Κάθε γλώσσα με το δικό της όνομα, όπως εμφανίζεται στο μενού. */
export const LANGS: { value: Lang; label: string }[] = [
  { value: 'el', label: 'Ελληνικά' },
  { value: 'en', label: 'English' },
  { value: 'it', label: 'Italiano' },
  { value: 'de', label: 'Deutsch' },
  { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' },
];

const DICTS: Record<Exclude<Lang, 'el'>, Record<string, string>> = { en: EN, it: IT, de: DE, fr: FR, es: ES };

const KEY = 'devportal.lang';
const listeners = new Set<() => void>();
let current: Lang = read();

function read(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    return LANGS.find((l) => l.value === saved)?.value ?? 'el';
  } catch {
    return 'el';
  }
}

export function setLang(lang: Lang) {
  current = lang;
  if (lang === 'el') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, lang);
  document.documentElement.lang = lang;
  listeners.forEach((l) => l());
}

export const getLang = () => current;

export function initLang() {
  document.documentElement.lang = current;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useLang(): [Lang, (l: Lang) => void] {
  return [useSyncExternalStore(subscribe, () => current), setLang];
}

// Μακρύτερα πρώτα: «Αντιγραφή αριθμού» πριν από «Αντιγραφή».
const PREFIXES = Object.keys(EN).sort((a, b) => b.length - a.length);

/**
 * Μετάφραση ενός κειμένου. Ακριβές ταίριασμα, αλλιώς πρόθεμα που ακολουθείται από κενό
 * ή παρένθεση (π.χ. «Αντιγραφή Generate Token», «Εισαγωγή (12)») — το υπόλοιπο μένει ως έχει.
 */
export function tr(text: string, lang: Lang = current): string {
  if (lang === 'el') return text;
  const dict = DICTS[lang];
  const s = text.trim();
  if (!s) return text;
  const lead = text.slice(0, text.indexOf(s));
  const tail = text.slice(lead.length + s.length);
  const exact = dict[s] ?? (Object.hasOwn(TEXTS, s) ? TEXTS[s as keyof typeof TEXTS][TEXT_INDEX[lang]] : undefined);
  if (exact !== undefined) return lead + exact + tail;
  for (const k of PREFIXES) {
    if (s.length > k.length && s.startsWith(k) && /[\s(]/.test(s[k.length])) return lead + dict[k] + s.slice(k.length) + tail;
  }
  return text;
}

/** Μεταφράζει τα κείμενα ενός ReactNode (και μέσα σε fragments / απλά στοιχεία όπως <span>). */
export function trNode(node: ReactNode, lang: Lang = current): ReactNode {
  if (lang === 'el') return node;
  if (typeof node === 'string') return tr(node, lang);
  if (Array.isArray(node)) return Children.map(node, (n) => trNode(n, lang));
  if (isValidElement<{ children?: ReactNode }>(node) && (node.type === Fragment || typeof node.type === 'string')) {
    const children = node.props.children;
    return children === undefined ? node : cloneElement(node, undefined, trNode(children, lang));
  }
  return node;
}

/** Κείμενο που υπάρχει σε κάποιο λεξικό· αν λείπει, δεν περνάει το typecheck. */
export type Text = TextKey | keyof typeof TEXTS;

/** Κείμενο στην τρέχουσα γλώσσα, με τιμές στη θέση των {x}: msg('{n} βήματα', { n: 3 }). Μέσα σε component: useT(). */
export function msg(text: Text, vars?: Record<string, string | number>): string {
  const s = tr(text);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** `const tx = useT(); tx('Αποθήκευση')` — ξανασχεδιάζεται όταν αλλάζει η γλώσσα. */
export function useT() {
  useLang();
  return msg;
}

/** `<T>Άλλο workflow</T>` για κουμπιά που δεν είναι <Button>. */
export function T({ children }: { children: ReactNode }) {
  const [lang] = useLang();
  return <>{trNode(children, lang)}</>;
}
