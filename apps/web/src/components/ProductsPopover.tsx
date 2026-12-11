import { KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api/client';
import type { CustomerOverview, Product } from '../api/types';
import { Icon } from './ui';
import { tr, useLang, useT } from '../lib/i18n';

/** «  spo   plus » -> «spo plus» (ίδιο με το API) */
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
const byName = (a: Product, b: Product) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/**
 * Pill «Προϊόντα (N) ▾» / «+ Προϊόντα» με popover: αναζήτηση, checklist όλων των προϊόντων και
 * «+ Προσθήκη «…»» για νέο (κοινό για όλους). Κάθε κλικ αλλάζει αμέσως τον πελάτη (optimistic) και αν
 * αποτύχει γυρνάει πίσω μόνο εκείνη η αλλαγή.
 *
 * Αυτόνομο: φέρνει μόνο του τη λίστα προϊόντων και ενημερώνει το cache ['customer', customerNumber],
 * οπότε μπορεί να μπει οπουδήποτε υπάρχει ο αριθμός πελάτη και τα προϊόντα του.
 */
export function ProductsPopover({ customerNumber, assigned, canEdit }: { customerNumber: string; assigned: Product[]; canEdit: boolean }) {
  const tx = useT();
  const qc = useQueryClient();
  const [lang] = useLang();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // προϊόντα με αίτημα σε εξέλιξη: δεν ξαναπατιούνται μέχρι να απαντήσει ο server (σωστή σειρά αιτημάτων)
  const [pending, setPending] = useState<Set<number>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const all = useQuery({ queryKey: ['products'], queryFn: () => api<Product[]>('/products'), enabled: open && canEdit });
  const customerKey = ['customer', customerNumber];
  const mutationKey = ['customer-products', customerNumber];

  // ---------- κλείσιμο με κλικ έξω / Escape ----------
  const close = (focusPill = false) => {
    setOpen(false);
    setSearch('');
    setError(null);
    if (focusPill) pillRef.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // ---------- optimistic ενημέρωση του πελάτη ----------
  const patchCustomer = (fn: (list: Product[]) => Product[]) =>
    qc.setQueryData<CustomerOverview>(customerKey, (old) => (old ? { ...old, products: fn(old.products).sort(byName) } : old));
  const withProduct = (p: Product, on: boolean) => (list: Product[]) =>
    on ? [...list.filter((x) => x.id !== p.id), p] : list.filter((x) => x.id !== p.id);
  const setBusy = (id: number, busy: boolean) =>
    setPending((s) => {
      const n = new Set(s);
      if (busy) n.add(id);
      else n.delete(id);
      return n;
    });
  // ξαναφερνουμε τον πελατη (και το ιστορικο του) μονο οταν τελειωσει και το τελευταιο αιτημα,
  // αλλιως ενα refetch στη μεση θα εδειχνε για λιγο παλια κατασταση
  const settle = () => {
    if (qc.isMutating({ mutationKey }) <= 1) qc.invalidateQueries({ queryKey: customerKey });
  };

  const toggle = useMutation({
    mutationKey,
    mutationFn: ({ product, on }: { product: Product; on: boolean }) =>
      api<Product[]>(`/customers/${customerNumber}/products/${product.id}`, { method: on ? 'PUT' : 'DELETE' }),
    onMutate: async ({ product, on }) => {
      setError(null);
      setBusy(product.id, true);
      await qc.cancelQueries({ queryKey: customerKey, exact: true });
      patchCustomer(withProduct(product, on));
    },
    // γυρναμε πισω ΜΟΝΟ αυτη την αλλαγη (οχι ολοκληρη τη λιστα), για να μη χαθουν αλλα κλικ που τρεχουν παραλληλα
    onError: (e, { product, on }) => {
      patchCustomer(withProduct(product, !on));
      setError(errorMessage(e));
    },
    onSettled: (_d, _e, { product }) => {
      setBusy(product.id, false);
      settle();
    },
  });

  const create = useMutation({
    mutationKey,
    mutationFn: async (name: string) => {
      const product = await api<Product>('/products', { method: 'POST', body: { name } });
      await api<Product[]>(`/customers/${customerNumber}/products/${product.id}`, { method: 'PUT' });
      return product;
    },
    onMutate: () => setError(null),
    onSuccess: (product) => {
      qc.setQueryData<Product[]>(['products'], (old) => (old ? [...old.filter((p) => p.id !== product.id), product].sort(byName) : old));
      qc.invalidateQueries({ queryKey: ['products'] });
      patchCustomer(withProduct(product, true));
      setSearch('');
      setActive(0);
    },
    onError: (e) => setError(errorMessage(e)),
    onSettled: settle,
  });

  // ---------- λίστα ----------
  const assignedIds = useMemo(() => new Set(assigned.map((p) => p.id)), [assigned]);
  const query = normalize(search);
  const q = query.toLowerCase();
  const products = canEdit ? (all.data ?? []) : assigned;
  const filtered = q ? products.filter((p) => p.name.toLowerCase().includes(q)) : products;
  // νεο μονο αν δεν υπαρχει ιδιο ονομα (χωρις διακριση πεζων/κεφαλαιων)
  const canCreate = canEdit && !!query && all.isSuccess && !products.some((p) => p.name.toLowerCase() === q);
  const rowCount = filtered.length + (canCreate ? 1 : 0);
  const activeIndex = Math.min(active, Math.max(rowCount - 1, 0));

  const pick = (index: number) => {
    if (index < filtered.length) {
      const p = filtered[index];
      if (!pending.has(p.id)) toggle.mutate({ product: p, on: !assignedIds.has(p.id) });
    } else if (canCreate && !create.isPending) {
      create.mutate(query);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rowCount) return;
      setActive((activeIndex + (e.key === 'ArrowDown' ? 1 : rowCount - 1)) % rowCount);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rowCount) pick(activeIndex);
    }
  };

  // ο viewer χωρις προϊοντα δεν εχει τιποτα να δει ή να κανει
  if (!canEdit && assigned.length === 0) return null;

  const optionId = (i: number) => `${listId}-${i}`;
  const label = tr(assigned.length ? `Προϊόντα (${assigned.length})` : 'Προϊόντα', lang);

  return (
    <div className="products" ref={rootRef}>
      <button
        ref={pillRef}
        type="button"
        className={`products-pill${assigned.length ? '' : ' empty'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {!assigned.length && <Icon name="plus" size={13} />}
        {label}
        {assigned.length > 0 && <Icon name="down" size={13} />}
      </button>

      {open && (
        <div className="popover products-popover" role="dialog" aria-label={tx('Προϊόντα πελάτη')}>
          {canEdit && (
            <input
              className="input products-search"
              autoFocus
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              placeholder={tx('Αναζήτηση ή προσθήκη προϊόντος…')}
              aria-label={tx('Αναζήτηση ή προσθήκη προϊόντος…')}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={rowCount ? optionId(activeIndex) : undefined}
              maxLength={80}
            />
          )}

          {canEdit && all.isPending ? (
            <div className="products-note">{tx('Φόρτωση…')}</div>
          ) : canEdit && all.isError ? (
            <div className="products-note error">{errorMessage(all.error)}</div>
          ) : (
            <ul className="products-list" id={listId} role="listbox" aria-multiselectable>
              {filtered.map((p, i) => {
                const checked = assignedIds.has(p.id);
                return (
                  <li
                    key={p.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={checked}
                    aria-disabled={!canEdit || pending.has(p.id)}
                    className={`products-option${canEdit && i === activeIndex ? ' active' : ''}${canEdit ? '' : ' readonly'}`}
                    onMouseEnter={() => setActive(i)}
                    // mousedown preventDefault: το focus μενει στην αναζητηση
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => canEdit && pick(i)}
                  >
                    {canEdit && (
                      <span className={`products-check${checked ? ' on' : ''}`} aria-hidden>
                        {checked && <Icon name="check" size={12} />}
                      </span>
                    )}
                    <span className="products-name">{p.name}</span>
                  </li>
                );
              })}
              {canCreate && (
                <li
                  id={optionId(filtered.length)}
                  role="option"
                  aria-selected={false}
                  aria-disabled={create.isPending}
                  className={`products-option products-create${activeIndex === filtered.length ? ' active' : ''}`}
                  onMouseEnter={() => setActive(filtered.length)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(filtered.length)}
                >
                  <Icon name="plus" size={13} />
                  <span className="products-name">{tx('Προσθήκη «{q}»', { q: query }) + (create.isPending ? '…' : '')}</span>
                </li>
              )}
              {!rowCount && <li className="products-note">{query ? tx('Κανένα αποτέλεσμα') : tx('Δεν υπάρχουν προϊόντα')}</li>}
            </ul>
          )}

          {error && (
            <div className="products-note error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
