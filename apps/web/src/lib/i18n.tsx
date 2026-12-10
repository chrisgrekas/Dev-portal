import { Children, Fragment, ReactNode, cloneElement, isValidElement, useSyncExternalStore } from 'react';
import { EN } from './i18n-en';

/**
 * Γλώσσα για κουμπιά και tabs (EL/EN). Τα υπόλοιπα κείμενα και ό,τι έρχεται από το myClaim
 * ή γράφουν οι χρήστες μένουν όπως είναι.
 *
 * Τα κείμενα γράφονται στα ελληνικά στον κώδικα· το `EN` είναι λεξικό ελληνικό → αγγλικό.
 * Κείμενο που δεν υπάρχει στο λεξικό (π.χ. όνομα από το myClaim) εμφανίζεται αυτούσιο.
 */
export type Lang = 'el' | 'en';

const KEY = 'devportal.lang';
const listeners = new Set<() => void>();
let current: Lang = read();

function read(): Lang {
  try {
    return localStorage.getItem(KEY) === 'en' ? 'en' : 'el';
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
  const s = text.trim();
  if (!s) return text;
  const lead = text.slice(0, text.indexOf(s));
  const tail = text.slice(lead.length + s.length);
  const exact = EN[s];
  if (exact !== undefined) return lead + exact + tail;
  for (const k of PREFIXES) {
    if (s.length > k.length && s.startsWith(k) && /[\s(]/.test(s[k.length])) return lead + EN[k] + s.slice(k.length) + tail;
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

/** `const t = useT(); t('Αποθήκευση')` — ξανασχεδιάζεται όταν αλλάζει η γλώσσα. */
export function useT() {
  const [lang] = useLang();
  return (text: string) => tr(text, lang);
}

/** `<T>Άλλο workflow</T>` για κουμπιά που δεν είναι <Button>. */
export function T({ children }: { children: ReactNode }) {
  const [lang] = useLang();
  return <>{trNode(children, lang)}</>;
}
