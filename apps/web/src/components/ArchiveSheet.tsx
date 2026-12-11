import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { Sheet } from './Sheet';
import { Button, Field } from './ui';
import { formatDateTime } from '../lib/format';
import { useT } from '../lib/i18n';

/**
 * «Διαγραφή» (αρχειοθέτηση) και επαναφορά rule ή ruleset. Τίποτα δεν σβήνεται: κρύβεται από λίστες, αναζήτηση,
 * πελάτες, rulesets και workflows, και η επαναφορά το γυρίζει όπως ήταν (εκδόσεις, συνδέσεις, ιστορικό).
 */
export function ArchiveSheet({
  kind,
  item,
  restore = false,
  warnings = [],
  onClose,
}: {
  kind: 'rule' | 'ruleset';
  item: { id: number; name: string };
  /** true = επαναφορά αρχειοθετημένου */
  restore?: boolean;
  /** Τι επηρεάζεται, π.χ. «Το καλούν: …» */
  warnings?: string[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const base = kind === 'rule' ? '/rules' : '/rulesets';
  const m = useMutation({
    mutationFn: () => api(`${base}/${item.id}/${restore ? 'restore' : 'archive'}`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: () => {
      onClose();
      // φαίνεται (ή κρύβεται) σε πελάτες, rulesets, workflows, λίστες και ιστορικό: ανανεώνονται όλα
      qc.invalidateQueries();
    },
  });
  const what = kind === 'rule' ? 'rule' : 'ruleset';
  return (
    <Sheet
      title={restore ? `Επαναφορά «${item.name}»` : `Διαγραφή «${item.name}»;`}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={restore ? 'Επαναφορά' : 'Διαγραφή'}
      submitVariant={restore ? undefined : 'danger'}
      submitDisabled={(!restore && confirm.trim() !== item.name.trim()) || !reason.trim()}
      busy={m.isPending}
      error={m.error}
    >
      {restore ? (
        <p className="sheet-note">Το {what} εμφανίζεται ξανά παντού, με τις συνδέσεις που είχε πριν τη διαγραφή.</p>
      ) : (
        <>
          {warnings.map((w) => (
            <p key={w} className="sheet-note sheet-note-warn">{w}</p>
          ))}
          <p className="sheet-note">
            {kind === 'rule'
              ? 'Το rule δεν θα φαίνεται σε λίστες, αναζήτηση, πελάτες, rulesets και workflows. Οι εκδόσεις του, οι συνδέσεις του και το ιστορικό μένουν, και μπορεί να γίνει επαναφορά από τη σελίδα του.'
              : 'Το ruleset δεν θα φαίνεται σε λίστες, αναζήτηση, πελάτες και workflows. Οι συνδέσεις του (πελάτες, βήματα, rules) και το ιστορικό μένουν, και μπορεί να γίνει επαναφορά από τη σελίδα του.'}
          </p>
          <Field label={`Γράψε το όνομα του ${what} για επιβεβαίωση`} htmlFor="archive-name">
            <input id="archive-name" className="input" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-autofocus required />
          </Field>
        </>
      )}
      <Field label={restore ? 'Γιατί επανέρχεται;' : 'Γιατί διαγράφεται;'} htmlFor="archive-reason">
        <input id="archive-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus={restore || undefined} required />
      </Field>
    </Sheet>
  );
}

/** Μπάρα στη σελίδα αρχειοθετημένου rule / ruleset. */
export function ArchivedBanner({ kind, archivedAt, onRestore }: { kind: 'rule' | 'ruleset'; archivedAt: string; onRestore?: () => void }) {
  const tx = useT();
  return (
    <div className="archived-banner" role="status">
      <span>
        <strong>{tx('Διαγραμμένο')}</strong>{' '}
        {tx(
          kind === 'rule'
            ? 'στις {when}. Δεν φαίνεται πουθενά αλλού στο portal· οι εκδόσεις και οι συνδέσεις του μένουν.'
            : 'στις {when}. Δεν φαίνεται πουθενά αλλού στο portal· οι συνδέσεις του μένουν.',
          { when: formatDateTime(archivedAt) },
        )}
      </span>
      {onRestore && (
        <Button variant="secondary" onClick={onRestore}>
          Επαναφορά
        </Button>
      )}
    </div>
  );
}
