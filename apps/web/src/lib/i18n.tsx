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

const DICTS: Record<Exclude<Lang, 'el'>, Partial<Record<string, string>>> = { en: EN, it: IT, de: DE, fr: FR, es: ES };
const ROWS: Partial<Record<string, readonly (string | undefined)[]>> = TEXTS;

/** Μετάφραση που έγραψε χρήστης μέσα από το portal (GET /translations). */
export type Translation = { lang: Lang; key: string; text: string };
let overrides = new Map<string, string>();
const overrideId = (lang: Lang, key: string) => `${lang}:${key}`;

/** Η μετάφραση ενός κειμένου: πρώτα του χρήστη, μετά του κώδικα. undefined = λείπει. */
export function lookup(key: string, lang: Lang): string | undefined {
  if (lang === 'el') return key;
  const row = Object.hasOwn(ROWS, key) ? ROWS[key] : undefined;
  const dict = Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : undefined;
  return overrides.get(overrideId(lang, key)) || dict || row?.[TEXT_INDEX[lang]] || undefined;
}
const isKnown = (key: string) => Object.hasOwn(EN, key) || Object.hasOwn(ROWS, key);

const KEY = 'devportal.lang';
const listeners = new Set<() => void>();
let current: Lang = read();
// αλλάζει με κάθε αλλαγή γλώσσας ή μετάφρασης, ώστε να ξανασχεδιαστούν όσα δείχνουν κείμενα
let version = 0;
const notify = () => {
  version++;
  listeners.forEach((l) => l());
};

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
  shown.clear();
  missing.clear();
  notify();
}

export function setOverrides(rows: Translation[]) {
  overrides = new Map(rows.map((r) => [overrideId(r.lang, r.key), r.text]));
  missing.clear();
  notify();
}

// ---------- ποιο κείμενο δείχνεται πού (για τη διόρθωση με δεξί κλικ) ----------
export type TextMatch = { key: string; missing: boolean };
const MAX_SHOWN = 5_000;
/** κείμενο όπως εμφανίζεται -> κλειδιά από τα οποία βγήκε (π.χ. «3 passaggi» -> «{n} βήματα») */
const shown = new Map<string, Set<string>>();
const missing = new Set<string>();

function remember(output: string, key: string, isMissing: boolean) {
  const keys = shown.get(output) ?? new Set();
  keys.add(key);
  // ξανά στο τέλος: όταν γεμίσει, φεύγουν όσα έχουν καιρό να εμφανιστούν
  shown.delete(output);
  shown.set(output, keys);
  if (shown.size > MAX_SHOWN) shown.delete(shown.keys().next().value!);
  if (isMissing) missing.add(output);
}

export const hasMissing = () => missing.size > 0;
export const isMissingText = (s: string) => missing.has(s);
export const keysOf = (s: string): TextMatch[] => [...(shown.get(s) ?? [])].map((key) => ({ key, missing: lookup(key, current) === undefined }));

export const getLang = () => current;

export function initLang() {
  document.documentElement.lang = current;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useLang(): [Lang, (l: Lang) => void] {
  useTextVersion();
  return [current, setLang];
}

/** Για useMemo / useEffect που κρατούν μεταφρασμένα κείμενα. */
export const useTextVersion = () => useSyncExternalStore(subscribe, () => version);

// Μακρύτερα πρώτα: «Αντιγραφή αριθμού» πριν από «Αντιγραφή».
const PREFIXES = Object.keys(EN).sort((a, b) => b.length - a.length);

/**
 * Μετάφραση ενός κειμένου. Ακριβές ταίριασμα, αλλιώς πρόθεμα που ακολουθείται από κενό
 * ή παρένθεση (π.χ. «Αντιγραφή Generate Token», «Εισαγωγή (12)») — το υπόλοιπο μένει ως έχει.
 * Γνωστό κείμενο χωρίς μετάφραση σε αυτή τη γλώσσα μένει στα ελληνικά.
 */
export function tr(text: string, lang: Lang = current): string {
  if (lang === 'el') return text;
  const s = text.trim();
  if (!s) return text;
  const lead = text.slice(0, text.indexOf(s));
  const tail = text.slice(lead.length + s.length);
  const exact = lookup(s, lang);
  if (exact !== undefined || isKnown(s)) {
    remember(exact ?? s, s, exact === undefined);
    return lead + (exact ?? s) + tail;
  }
  for (const k of PREFIXES) {
    if (s.length > k.length && s.startsWith(k) && /[\s(]/.test(s[k.length])) {
      const prefix = lookup(k, lang);
      const output = (prefix ?? k) + s.slice(k.length);
      remember(output, k, prefix === undefined);
      return lead + output + tail;
    }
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

/** Κείμενο του portal. Τα γνωστά για το autocomplete· αν λείπει από τα λεξικά, δείχνεται στα ελληνικά. */
export type Text = TextKey | keyof typeof TEXTS | (string & {});

/** Κείμενο στην τρέχουσα γλώσσα, με τιμές στη θέση των {x}: msg('{n} βήματα', { n: 3 }). Μέσα σε component: useT(). */
export function msg(text: Text, vars?: Record<string, string | number>): string {
  const s = lookup(text, current);
  const output = (s ?? text).replace(/\{(\w+)\}/g, (m, k: string) => (vars && k in vars ? String(vars[k]) : m));
  if (current !== 'el') remember(output.trim(), text, s === undefined);
  return output;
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
