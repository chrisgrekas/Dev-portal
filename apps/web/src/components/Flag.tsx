import { ReactNode } from 'react';
import type { Lang } from '../lib/i18n';

// SVG και όχι emoji: τα Windows δείχνουν τα emoji σημαιών ως γράμματα («DE»).
// Όλες σε 18×12. Διακοσμητικές — το όνομα της γλώσσας είναι πάντα δίπλα.
const vertical = (a: string, b: string, c: string) => (
  <>
    <path fill={a} d="M0 0h6v12H0z" />
    <path fill={b} d="M6 0h6v12H6z" />
    <path fill={c} d="M12 0h6v12h-6z" />
  </>
);

const FLAGS: Record<Lang, ReactNode> = {
  // 9 ρίγες ύψους 4/3, σταυρός πάνω αριστερά
  el: (
    <>
      <path fill="#0d5eaf" d="M0 0h18v12H0z" />
      <path stroke="#fff" strokeWidth="1.3333" d="M0 2h18M0 4.6667h18M0 7.3333h18M0 10h18" />
      <path fill="#0d5eaf" d="M0 0h6.6667v6.6667H0z" />
      <path stroke="#fff" strokeWidth="1.3333" d="M3.3333 0v6.6667M0 3.3333h6.6667" />
    </>
  ),
  en: (
    <>
      <path fill="#012169" d="M0 0h18v12H0z" />
      <path stroke="#fff" strokeWidth="2.4" d="m0 0 18 12M18 0 0 12" />
      <path stroke="#c8102e" strokeWidth="0.9" d="m0 0 18 12M18 0 0 12" />
      <path stroke="#fff" strokeWidth="4" d="M9 0v12M0 6h18" />
      <path stroke="#c8102e" strokeWidth="2.4" d="M9 0v12M0 6h18" />
    </>
  ),
  it: vertical('#009246', '#fff', '#ce2b37'),
  de: (
    <>
      <path fill="#000" d="M0 0h18v4H0z" />
      <path fill="#d00" d="M0 4h18v4H0z" />
      <path fill="#ffce00" d="M0 8h18v4H0z" />
    </>
  ),
  fr: vertical('#0055a4', '#fff', '#ef4135'),
  es: (
    <>
      <path fill="#aa151b" d="M0 0h18v12H0z" />
      <path fill="#f1bf00" d="M0 3h18v6H0z" />
    </>
  ),
};

export function Flag({ lang }: { lang: Lang }) {
  return (
    <svg className="flag" width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
      {FLAGS[lang]}
    </svg>
  );
}
