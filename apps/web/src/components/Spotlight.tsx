import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { SearchHit, SearchResults } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { CUSTOMER_NUMBER_RE, readRecent } from '../lib/customer';
import { useDebounced } from '../lib/hooks';
import { CATEGORY_LABEL } from '../pages/wiki/wiki';
import { Icon } from './ui';
import { msg, tr, useT } from '../lib/i18n';

type Item = { key: string; group: string; label: ReactNode; sub?: ReactNode; path?: string; go: () => void };

const pathText = ({ path, morePaths }: SearchHit) =>
  path
    ? [path.customer?.name ?? msg('Χωρίς πελάτη'), ...path.parts].join(' › ') + (morePaths ? ` · ${msg('+{n} ακόμα', { n: morePaths })}` : '')
    : msg('Χωρίς πελάτη');

/**
 * Global Spotlight (⌘K / Ctrl+K): πελάτες (7ψήφιο ή όνομα), rulesets και rules με τη διαδρομή τους,
 * και άρθρα wiki (που βρίσκονται και από τα πεδία myClaim/weDAT μέσα τους).
 * ↑ ↓ για επιλογή, Enter για άνοιγμα, Esc για κλείσιμο.
 */
export function Spotlight({ onClose }: { onClose: () => void }) {
  const tx = useT();
  const navigate = useNavigate();
  const location = useLocation();
  // ο πελάτης που είναι ανοιχτός (σελίδα του ή ?c=…): η δική του διαδρομή εμφανίζεται πρώτη
  const current = /^\/customers\/(\d{7})$/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get('c') ?? '';
  const customer = CUSTOMER_NUMBER_RE.test(current) ? current : undefined;
  const { canEdit } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const term = q.trim();
  const dq = useDebounced(term, 120);

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
    return () => {
      if (d?.open) d.close();
    };
  }, []);

  const { data, isFetching } = useQuery({
    queryKey: ['search', dq, customer],
    queryFn: () => api<SearchResults>('/search', { query: { q: dq, customer } }),
    enabled: dq.length > 0,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });

  const go = (path: string) => {
    onClose();
    navigate(path);
  };

  const items = useMemo<Item[]>(() => {
    if (!term) {
      return readRecent().map((c) => ({
        key: `r${c.customerNumber}`,
        group: tx('Πρόσφατοι πελάτες'),
        label: c.name,
        sub: <span className="mono">{c.customerNumber}</span>,
        go: () => go(`/customers/${c.customerNumber}`),
      }));
    }
    const res = dq === term ? data : undefined;
    const out: Item[] = [];
    const exact = CUSTOMER_NUMBER_RE.test(term);
    (res?.customers ?? []).forEach((c) =>
      out.push({
        key: `c${c.id}`,
        group: tx('Πελάτες'),
        label: c.name,
        sub: <span className="mono">{c.customerNumber}</span>,
        go: () => go(`/customers/${c.customerNumber}`),
      }),
    );
    if (exact && res && !res.customers.some((c) => c.customerNumber === term)) {
      out.push(
        canEdit
          ? { key: 'new', group: tx('Πελάτες'), label: tx('Δημιουργία πελάτη {n}', { n: term }), sub: tx('Νέος'), go: () => go(`/?new=${term}`) }
          : { key: 'none', group: tx('Πελάτες'), label: tx('Δεν υπάρχει πελάτης {n}', { n: term }), go: () => undefined },
      );
    }
    const hit = (kind: 'rulesets' | 'rules', group: string) => (h: SearchHit) =>
      out.push({
        key: `${kind}${h.id}`,
        group,
        label: <span className="mono">{h.name}</span>,
        path: pathText(h),
        // ?c=… ώστε το «πίσω» να γυρίζει στον πελάτη της διαδρομής
        go: () => go(`/${kind}/${h.id}?c=${h.path?.customer?.customerNumber ?? 'all'}`),
      });
    (res?.rulesets ?? []).forEach(hit('rulesets', 'Rulesets'));
    (res?.rules ?? []).forEach(hit('rules', 'Rules'));
    (res?.articles ?? []).forEach((a) =>
      out.push({ key: `a${a.id}`, group: 'Wiki', label: a.title, sub: tr(CATEGORY_LABEL[a.category]), go: () => go(`/wiki/${a.id}`) }),
    );
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, dq, data, canEdit]);

  useEffect(() => {
    setActive(0);
  }, [dq]);

  // Το ενεργό αποτέλεσμα πάντα ορατό.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  let lastGroup = '';
  const pending = term.length > 0 && (dq !== term || (isFetching && !data));

  return (
    <dialog
      ref={dialogRef}
      className="spotlight"
      aria-label={tx('Αναζήτηση')}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="spotlight-input">
        <Icon name="search" size={20} />
        <input
          autoFocus
          value={q}
          placeholder={tx('Πελάτης, rule, ruleset, status ή άρθρο')}
          aria-label={tx('Αναζήτηση')}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            const v = e.target.value;
            setQ(/^\s*\d+\s*$/.test(v) ? v.replace(/\s/g, '') : v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (items[active]) items[active].go();
              else if (CUSTOMER_NUMBER_RE.test(term)) go(`/customers/${term}`);
            }
          }}
        />
        {pending && <span className="spinner spinner-muted" aria-hidden="true" />}
      </div>

      <div className="spotlight-results" ref={listRef} role="listbox">
        {items.map((it, i) => {
          const header = it.group !== lastGroup ? it.group : null;
          lastGroup = it.group;
          return (
            <div key={it.key}>
              {header && <div className="spotlight-group">{header}</div>}
              <button
                type="button"
                role="option"
                data-index={i}
                aria-selected={i === active}
                className={`spotlight-item${i === active ? ' active' : ''}${it.key === 'new' ? ' create' : ''}`}
                onMouseMove={() => setActive(i)}
                onClick={() => it.go()}
              >
                <span className="spotlight-main">
                  <span className="spotlight-label">
                    {it.key === 'new' && <Icon name="plus" size={14} />}
                    {it.label}
                  </span>
                  {it.path && (
                    <span className="spotlight-path" title={it.path}>
                      {it.path}
                    </span>
                  )}
                </span>
                {it.sub && <span className="spotlight-sub">{it.sub}</span>}
              </button>
            </div>
          );
        })}
        {term && !pending && items.length === 0 && <div className="spotlight-empty">{tx('Κανένα αποτέλεσμα για «{q}»', { q: term })}</div>}
        {!term && items.length === 0 && <div className="spotlight-empty">{tx('Γράψε πελάτη, rule, ruleset, status ή άρθρο.')}</div>}
      </div>

      <div className="spotlight-footer">
        <span>
          <kbd className="kbd">↑</kbd>
          <kbd className="kbd">↓</kbd> {tx('επιλογή')}
        </span>
        <span>
          <kbd className="kbd">↵</kbd> {tx('άνοιγμα')}
        </span>
        <span>
          <kbd className="kbd">esc</kbd> {tx('κλείσιμο')}
        </span>
      </div>
    </dialog>
  );
}
