import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import type { CustomerRef, WorkflowDetail, WorkflowImportPlan } from '../../api/types';
import { Sheet } from '../../components/Sheet';
import { Button, Field } from '../../components/ui';

const MAX_CHARS = 100_000; // ίδιο με το όριο του API

const EXAMPLE = `# Workflow: Όνομα
Trigger: Πότε ενεργοποιείται

| Κατάσταση | Επόμενη κατάσταση | Ρόλοι |
|---|---|---|
| Νέος | Σε εκτίμηση | Πραγματογνώμονας, Συνεργείο |
| Σε εκτίμηση | Ολοκληρωμένος | Πραγματογνώμονας |
| Ολοκληρωμένος | | |
`;

const rolesText = (roles: string[]) => (roles.length ? roles.join(', ') : 'χωρίς ρόλους');

/**
 * Νέο workflow (για πελάτη) ή ενημέρωση υπάρχοντος από markdown.
 * Κείμενο → προεπισκόπηση (δεν γράφει τίποτα) → επιβεβαίωση. Αν αλλάξει το κείμενο, θέλει νέα προεπισκόπηση.
 */
export function WorkflowImportSheet({
  workflow,
  customer,
  onClose,
}: {
  workflow?: { id: number; name: string };
  customer?: CustomerRef;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [markdown, setMarkdown] = useState('');
  const [plan, setPlan] = useState<WorkflowImportPlan | null>(null);
  const [deleteMissing, setDeleteMissing] = useState(false);
  const [reason, setReason] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);

  const preview = useMutation({
    mutationFn: () => api<WorkflowImportPlan>('/workflows/import/preview', { method: 'POST', body: { markdown, workflowId: workflow?.id } }),
    onSuccess: (p) => {
      setPlan(p);
      setDeleteMissing(false); // η διαγραφή επιλέγεται κάθε φορά, για όσα δείχνει η τωρινή προεπισκόπηση
    },
  });
  const apply = useMutation({
    mutationFn: () =>
      api<WorkflowDetail>('/workflows/import', {
        method: 'POST',
        body: {
          markdown,
          workflowId: workflow?.id,
          token: plan?.token ?? undefined,
          deleteMissing,
          customerIds: !workflow && customer ? [customer.id] : undefined,
          reason: reason.trim(),
        },
      }),
    onSuccess: (wf) => {
      for (const key of ['workflow', 'workflows', 'customer', 'changelog', 'ruleset', 'rulesets']) qc.invalidateQueries({ queryKey: [key] });
      if (workflow) onClose();
      else navigate(`/workflows/${wf.id}${customer ? `?c=${customer.customerNumber}` : ''}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setPlan(null); // άλλαξε στο μεταξύ → νέα προεπισκόπηση
    },
  });

  const edit = (text: string) => {
    setMarkdown(text);
    setPlan(null);
    setFileError(null);
    preview.reset();
    apply.reset();
  };
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // για να ξαναδιαλέξεις το ίδιο αρχείο
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name)) return setFileError('Υποστηρίζονται μόνο αρχεία .md.');
    if (file.size > MAX_CHARS * 4) return setFileError('Το αρχείο είναι πολύ μεγάλο.');
    edit(await file.text());
  };

  const ready = plan !== null && plan.errors.length === 0;
  const missingCount = plan ? plan.steps.missing.length + plan.transitions.missing.length : 0;
  const willChange = ready && (plan.hasChanges || (deleteMissing && missingCount > 0));

  return (
    <Sheet
      title={workflow ? `Ενημέρωση «${workflow.name}» από md` : 'Νέο workflow από md'}
      size="lg"
      onClose={onClose}
      onSubmit={() => (ready ? apply.mutate() : preview.mutate())}
      submitLabel={!ready ? 'Προεπισκόπηση' : workflow ? 'Εφαρμογή' : 'Δημιουργία'}
      submitVariant={ready && deleteMissing ? 'danger' : 'primary'}
      submitDisabled={ready ? !willChange || !reason.trim() : !markdown.trim() || markdown.length > MAX_CHARS}
      busy={preview.isPending || apply.isPending}
      error={apply.error ?? preview.error}
    >
      <Field label="Markdown" htmlFor="wf-md" hint="Μία γραμμή για κάθε μετάβαση. Κενή επόμενη κατάσταση = τελική.">
        <textarea
          id="wf-md"
          className="input mono wf-import-text"
          rows={ready ? 6 : 14}
          placeholder={EXAMPLE}
          value={markdown}
          disabled={apply.isPending || preview.isPending}
          onChange={(e) => edit(e.target.value)}
          spellCheck={false}
        />
      </Field>
      <div className="wf-import-tools">
        <input ref={fileRef} type="file" accept=".md,.markdown,.txt" hidden onChange={onFile} />
        <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
          Επιλογή αρχείου
        </Button>
        {!markdown && (
          <Button variant="plain" size="sm" onClick={() => edit(EXAMPLE)}>
            Συμπλήρωση παραδείγματος
          </Button>
        )}
      </div>
      {fileError && (
        <div className="form-error" role="alert">
          {fileError}
        </div>
      )}

      {plan && plan.errors.length > 0 && (
        <div className="form-error" role="alert">
          Διόρθωσε τα παρακάτω και πάτα ξανά «Προεπισκόπηση»:
          <ul className="wf-import-list">
            {plan.errors.map((e, i) => (
              <li key={i}>
                {e.line !== null && `Γραμμή ${e.line}: `}
                {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {ready && (
        <>
          <div className="wf-import-plan" aria-live="polite">
            {plan.name && <Group title="Νέο όνομα" items={[`${plan.name.from} → ${plan.name.to}`]} />}
            {plan.trigger && <Group title="Πότε ενεργοποιείται" items={[`${plan.trigger.from ?? '—'} → ${plan.trigger.to}`]} />}
            <Group title="Νέες καταστάσεις" items={plan.steps.added} />
            <Group title="Νέες μεταβάσεις" items={plan.transitions.added.map((t) => `${t.from} → ${t.to} (${rolesText(t.roles)})`)} />
            <Group
              title="Αλλαγή ρόλων"
              items={plan.transitions.changed.map((t) => `${t.from} → ${t.to}: ${rolesText(t.before)} ⇒ ${rolesText(t.after)}`)}
            />
            <Group
              title="Λείπουν από το αρχείο"
              items={[
                ...plan.steps.missing.map((s) => `Κατάσταση «${s.name}»${s.rulesetCount ? ` (συνδεδεμένα rulesets: ${s.rulesetCount})` : ''}`),
                ...plan.transitions.missing.map((t) => `Μετάβαση ${t.from} → ${t.to}`),
              ]}
            />
            {!plan.hasChanges && <p className="sheet-note">Το αρχείο δεν προσθέτει ούτε αλλάζει κάτι.</p>}
          </div>
          {missingCount > 0 && (
            <label className="check-row">
              <input type="checkbox" checked={deleteMissing} onChange={(e) => setDeleteMissing(e.target.checked)} />
              <span>
                Διαγραφή όσων λείπουν από το αρχείο
                <span className="field-hint"> — αλλιώς μένουν όπως είναι. Τα rulesets δεν σβήνονται, χάνουν μόνο τη σύνδεση με την κατάσταση.</span>
              </span>
            </label>
          )}
          <Field label={workflow ? 'Γιατί γίνεται η αλλαγή;' : 'Αιτιολογία'} htmlFor="wf-md-reason">
            <input id="wf-md-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
          </Field>
        </>
      )}
    </Sheet>
  );
}

function Group({ title, items }: { title: string; items: ReactNode[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h3>
        {title} <span className="segmented-count">{items.length}</span>
      </h3>
      <ul className="wf-import-list">
        {items.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>
    </section>
  );
}
