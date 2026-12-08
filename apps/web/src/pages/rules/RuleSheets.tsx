import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { CustomerRef, Rule, RuleAction, RuleVersion } from '../../api/types';
import { ActionsField } from '../../components/actions/ActionEditor';
import { VersionDiff } from '../../components/actions/ActionsDiff';
import { CustomersField, EnvironmentsField } from '../../components/Pickers';
import { Sheet } from '../../components/Sheet';
import { Badge, Field, Segmented } from '../../components/ui';
import { BRANCH_META, BRANCHES, inBranch, isIncomplete, joinBranches, sameContent } from '../../lib/actions';

type Draft = { code: string; triggerCondition: string; actions: RuleAction[] };

const draftFrom = (v?: RuleVersion | null): Draft => ({
  code: v?.code ?? '',
  triggerCondition: v?.triggerCondition ?? '',
  // αντίγραφο: οι αλλαγές στη φόρμα δεν αγγίζουν τα cached δεδομένα της τρέχουσας έκδοσης
  actions: (v?.actions ?? []).map((a) => ({ ...a })),
});

const draftBody = (d: Draft) => ({ code: d.code, triggerCondition: d.triggerCondition, actions: d.actions });

/**
 * Περιεχόμενο έκδοσης: Trigger / Condition και Ενέργειες (Action Cards).
 * Ο ελεύθερος κώδικας δεν επεξεργάζεται πια από τη φόρμα· ο κώδικας παλιών εκδόσεων περνάει αμετάβλητος στη νέα.
 */
function VersionContentFields({ value, onChange, customerIds }: { value: Draft; onChange: (d: Draft) => void; customerIds?: number[] }) {
  const set = (patch: Partial<Draft>) => onChange({ ...value, ...patch });
  return (
    <>
      <Field label="Trigger / Condition" htmlFor="rule-trigger" hint="Προαιρετικό — πότε τρέχει, π.χ. Status = Deeplink Completed">
        <input
          id="rule-trigger"
          className="input mono"
          placeholder="Status = Deeplink Completed"
          value={value.triggerCondition}
          onChange={(e) => set({ triggerCondition: e.target.value })}
        />
      </Field>
      {/* Δύο κλάδοι με τον ίδιο editor. Το draft μένει μία λίστα (πρώτα pass, μετά fail) με branch σε κάθε ενέργεια. */}
      {BRANCHES.map((b) => {
        const list = inBranch(value.actions, b);
        const meta = BRANCH_META[b];
        return (
          <div key={b} className={`field branch-field branch-${b}${list.length ? '' : ' empty'}`}>
            <div className="branch-head">
              <Badge tone={meta.tone}>{meta.tag}</Badge>
              <span className="field-label">Ενέργειες — {meta.title}</span>
              {b === 'fail' && <span className="branch-optional">προαιρετικό</span>}
            </div>
            <ActionsField
              value={list}
              onChange={(next) =>
                set({ actions: b === 'pass' ? joinBranches(next, inBranch(value.actions, 'fail')) : joinBranches(inBranch(value.actions, 'pass'), next) })
              }
              customerIds={customerIds}
            />
            {b === 'pass' && <div className="field-hint">Με σειρά εκτέλεσης. Νέος τύπος; Γράψε το όνομά του στο «Προσθήκη ενέργειας».</div>}
          </div>
        );
      })}
    </>
  );
}

export function NewRuleSheet({
  onClose,
  initialCustomers = [],
  customerContext,
}: {
  onClose: () => void;
  initialCustomers?: CustomerRef[];
  customerContext?: string;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [myclaimId, setMyclaimId] = useState('');
  const [customers, setCustomers] = useState<CustomerRef[]>(initialCustomers);
  const [environmentIds, setEnvironmentIds] = useState<number[]>([]);
  const [draft, setDraft] = useState<Draft>(draftFrom(null));
  const [reason, setReason] = useState('');

  const m = useMutation({
    mutationFn: () =>
      api<Rule>('/rules', {
        method: 'POST',
        body: {
          name: name.trim(),
          description: description.trim() || undefined,
          myclaimId: myclaimId.trim() || undefined,
          ...draftBody(draft),
          reason: reason.trim() || undefined,
          customerIds: customers.map((c) => c.id),
          environmentIds,
        },
      }),
    onSuccess: (rule) => {
      qc.invalidateQueries({ queryKey: ['rules'] });
      qc.invalidateQueries({ queryKey: ['changelog'] });
      navigate(`/rules/${rule.id}${customerContext ? `?c=${customerContext}` : ''}`);
    },
  });

  return (
    <Sheet
      title="Νέο rule"
      size="lg"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Δημιουργία"
      submitDisabled={!name.trim() || draft.actions.some(isIncomplete)}
      busy={m.isPending}
      error={m.error}
    >
      <div className="form-grid">
        <Field label="Όνομα" htmlFor="rule-name">
          <input id="rule-name" className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
        </Field>
        <Field label="myClaim ID" htmlFor="rule-myclaim" hint="Προαιρετικό — για τον μελλοντικό συγχρονισμό.">
          <input id="rule-myclaim" className="input mono" value={myclaimId} onChange={(e) => setMyclaimId(e.target.value)} />
        </Field>
      </div>
      <Field label="Περιγραφή" htmlFor="rule-desc">
        <textarea id="rule-desc" className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="form-grid">
        <Field label="Πελάτες" htmlFor="rule-customers">
          <CustomersField id="rule-customers" value={customers} onChange={setCustomers} />
        </Field>
        <Field label="Περιβάλλοντα">
          <EnvironmentsField value={environmentIds} onChange={setEnvironmentIds} />
        </Field>
      </div>
      <VersionContentFields value={draft} onChange={setDraft} customerIds={customers.map((c) => c.id)} />
      <Field label="Αιτιολογία" htmlFor="rule-reason">
        <input id="rule-reason" className="input" placeholder="Αρχική καταχώρηση" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Sheet>
  );
}

export function EditRuleSheet({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(rule.name);
  const [description, setDescription] = useState(rule.description ?? '');
  const [myclaimId, setMyclaimId] = useState(rule.myclaimId ?? '');
  const [customers, setCustomers] = useState<CustomerRef[]>(rule.customers);
  const [environmentIds, setEnvironmentIds] = useState<number[]>(rule.environments.map((e) => e.id));
  const [reason, setReason] = useState('');

  const m = useMutation({
    mutationFn: () => {
      const mc = myclaimId.trim();
      return api<Rule>(`/rules/${rule.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          description: description.trim(),
          // null καθαρίζει το πεδίο· undefined το αφήνει όπως είναι
          myclaimId: mc ? mc : rule.myclaimId ? null : undefined,
          customerIds: customers.map((c) => c.id),
          environmentIds,
          reason: reason.trim(),
        },
      });
    },
    onSuccess: (updated) => {
      qc.setQueryData(['rule', rule.id], updated);
      qc.invalidateQueries({ queryKey: ['rules'] });
      qc.invalidateQueries({ queryKey: ['changelog'] });
      onClose();
    },
  });

  return (
    <Sheet
      title="Επεξεργασία στοιχείων"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitDisabled={!name.trim() || !reason.trim()}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note">Ο κώδικας δεν αλλάζει από εδώ — μόνο με νέα έκδοση.</p>
      <Field label="Όνομα" htmlFor="edit-name">
        <input id="edit-name" className="input mono" value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Περιγραφή" htmlFor="edit-desc">
        <textarea id="edit-desc" className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="myClaim ID" htmlFor="edit-myclaim">
        <input id="edit-myclaim" className="input mono" value={myclaimId} onChange={(e) => setMyclaimId(e.target.value)} />
      </Field>
      <Field label="Πελάτες" htmlFor="edit-customers">
        <CustomersField id="edit-customers" value={customers} onChange={setCustomers} />
      </Field>
      <Field label="Περιβάλλοντα">
        <EnvironmentsField value={environmentIds} onChange={setEnvironmentIds} />
      </Field>
      <Field label="Γιατί γίνεται η αλλαγή;" htmlFor="edit-reason">
        <input id="edit-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Field>
    </Sheet>
  );
}

export function NewVersionSheet({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const qc = useQueryClient();
  const current = rule.currentVersion;
  const [draft, setDraft] = useState<Draft>(() => draftFrom(current));
  const [reason, setReason] = useState('');
  const [view, setView] = useState<'edit' | 'diff'>('edit');
  const before = draftFrom(current);
  const unchanged = sameContent(before, draft);
  const nextVersion = (current?.version ?? 0) + 1;

  const m = useMutation({
    mutationFn: () =>
      api<RuleVersion>(`/rules/${rule.id}/versions`, { method: 'POST', body: { ...draftBody(draft), reason: reason.trim() } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rule', rule.id] });
      qc.invalidateQueries({ queryKey: ['rules'] });
      onClose();
    },
  });

  return (
    <Sheet
      title={`Νέα έκδοση · v${nextVersion}`}
      size="lg"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={`Αποθήκευση v${nextVersion}`}
      submitDisabled={unchanged || !reason.trim() || draft.actions.some(isIncomplete)}
      busy={m.isPending}
      error={m.error}
      footer={unchanged && <span className="sheet-footer-note">Καμία αλλαγή ακόμα</span>}
    >
      <div className="sheet-toolbar">
        <Segmented
          label="Προβολή"
          value={view}
          onChange={setView}
          options={[
            { value: 'edit', label: 'Επεξεργασία' },
            { value: 'diff', label: 'Αλλαγές' },
          ]}
        />
      </div>
      {view === 'edit' ? (
        <VersionContentFields value={draft} onChange={setDraft} customerIds={rule.customers.map((c) => c.id)} />
      ) : (
        <VersionDiff before={before} after={draft} label={`v${nextVersion - 1} → v${nextVersion}`} />
      )}
      <Field label="Γιατί αλλάζει;" htmlFor="version-reason" hint="Υποχρεωτικό — μένει μόνιμα στο ιστορικό.">
        <input
          id="version-reason"
          className="input"
          placeholder="π.χ. Νέο response στο Generate Token"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
        />
      </Field>
    </Sheet>
  );
}
