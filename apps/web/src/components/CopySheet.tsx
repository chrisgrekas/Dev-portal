import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useCustomerContext } from '../lib/customer';
import { Sheet } from './Sheet';
import { Field } from './ui';

/**
 * Αντιγραφή rule ή ruleset με νέο όνομα. Μετά ανοίγει το αντίγραφο, για να αλλάξεις ό,τι διαφέρει
 * (στο rule: «Νέα έκδοση» για τα actions· στο ruleset: «Επεξεργασία» για rules/βήματα).
 */
export function CopySheet({
  kind,
  source,
  linkTo,
  onClose,
}: {
  kind: 'rule' | 'ruleset';
  source: { id: number; name: string };
  /** Πώς γίνεται το link προς το αντίγραφο (π.χ. με ?c=πελάτης από τη σελίδα πελάτη). */
  linkTo?: (path: string) => string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ctx = useCustomerContext();
  const [name, setName] = useState(`${source.name} (αντίγραφο)`);
  const base = kind === 'rule' ? '/rules' : '/rulesets';

  const m = useMutation({
    mutationFn: () => api<{ id: number }>(`${base}/${source.id}/copy`, { method: 'POST', body: { name: name.trim() } }),
    onSuccess: (copy) => {
      qc.invalidateQueries({ queryKey: [kind === 'rule' ? 'rules' : 'rulesets'] });
      navigate((linkTo ?? ctx.link)(`${base}/${copy.id}`));
      onClose();
    },
  });

  return (
    <Sheet
      title={kind === 'rule' ? 'Αντιγραφή rule' : 'Αντιγραφή ruleset'}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Αντιγραφή"
      submitDisabled={!name.trim() || name.trim() === source.name}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note">
        {kind === 'rule'
          ? 'Αντιγράφονται η τρέχουσα έκδοση (κώδικας, trigger, actions), η περιγραφή, οι πελάτες και τα περιβάλλοντα. Μετά πατάς «Νέα έκδοση» στο αντίγραφο για να αλλάξεις τα actions που διαφέρουν.'
          : 'Αντιγράφονται η περιγραφή, το trigger, οι πελάτες και τα rules με την ίδια σειρά. Τα βήματα workflow δεν αντιγράφονται — τα ορίζεις από την «Επεξεργασία» του αντιγράφου.'}
      </p>
      <Field label="Όνομα αντιγράφου" htmlFor="copy-name">
        <input id="copy-name" className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
      </Field>
    </Sheet>
  );
}
