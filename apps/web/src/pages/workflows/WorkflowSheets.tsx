import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { STEP_COLORS, STEP_SHAPES } from '../../api/types';
import type { CustomerRef, StepColor, StepShape, WorkflowDetail, WorkflowStep } from '../../api/types';
import { CustomersField } from '../../components/Pickers';
import { Sheet } from '../../components/Sheet';
import { Field, Segmented } from '../../components/ui';
import { useEnvironments } from '../../lib/hooks';

function useInvalidateWorkflow() {
  const qc = useQueryClient();
  return (id?: number) => {
    if (id) qc.invalidateQueries({ queryKey: ['workflow', id] });
    qc.invalidateQueries({ queryKey: ['workflows'] });
    qc.invalidateQueries({ queryKey: ['changelog'] });
  };
}

export function WorkflowSheet({
  workflow,
  onClose,
  initialCustomers = [],
  customerContext,
}: {
  workflow?: WorkflowDetail;
  onClose: () => void;
  initialCustomers?: CustomerRef[];
  customerContext?: string;
}) {
  const isNew = !workflow;
  const navigate = useNavigate();
  const invalidate = useInvalidateWorkflow();
  const envs = useEnvironments();
  const [name, setName] = useState(workflow?.name ?? '');
  const [trigger, setTrigger] = useState(workflow?.trigger ?? '');
  const [description, setDescription] = useState(workflow?.description ?? '');
  const [environmentId, setEnvironmentId] = useState<number | null>(workflow?.environmentId ?? null);
  const [customers, setCustomers] = useState<CustomerRef[]>(workflow?.customers ?? initialCustomers);
  const [reason, setReason] = useState('');

  const m = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        trigger: trigger.trim(),
        description: description.trim() || (isNew ? undefined : ''),
        environmentId: isNew ? (environmentId ?? undefined) : environmentId,
        // Workflow αιτήματος πελάτη: δεν δένεται με πελάτες (ζει μόνο στο αίτημα).
        customerIds: workflow?.requestId ? undefined : customers.map((c) => c.id),
        reason: reason.trim() || undefined,
      };
      return isNew
        ? api<WorkflowDetail>('/workflows', { method: 'POST', body })
        : api<WorkflowDetail>(`/workflows/${workflow.id}`, { method: 'PATCH', body });
    },
    onSuccess: (wf) => {
      invalidate(wf.id);
      if (isNew) navigate(`/workflows/${wf.id}${customerContext ? `?c=${customerContext}` : ''}`);
      else onClose();
    },
  });

  return (
    <Sheet
      title={isNew ? 'Νέο workflow' : 'Επεξεργασία workflow'}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={isNew ? 'Δημιουργία' : 'Αποθήκευση'}
      submitDisabled={!name.trim() || !trigger.trim() || (!isNew && !reason.trim())}
      busy={m.isPending}
      error={m.error}
    >
      <Field label="Όνομα" htmlFor="wf-name">
        <input
          id="wf-name"
          className="input"
          placeholder="π.χ. Ροή φακέλου χωρίς deeplink"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus={isNew}
          required
        />
      </Field>
      <Field
        label="Πότε ενεργοποιείται"
        htmlFor="wf-trigger"
        hint="Υποχρεωτικό. Ένας πελάτης μπορεί να έχει πολλά workflows — εδώ φαίνεται πότε τρέχει αυτό."
      >
        <textarea
          id="wf-trigger"
          className="input"
          rows={2}
          placeholder="π.χ. Όταν ο φάκελος ανοίγει χωρίς deeplink"
          value={trigger}
          onChange={(e) => setTrigger(e.target.value)}
          required
        />
      </Field>
      <Field label="Περιγραφή" htmlFor="wf-desc">
        <textarea id="wf-desc" className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Περιβάλλον" htmlFor="wf-env">
        <select
          id="wf-env"
          className="select"
          value={environmentId ?? ''}
          onChange={(e) => setEnvironmentId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">—</option>
          {envs.data?.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
      </Field>
      {workflow?.request ? (
        <p className="sheet-note">Workflow του αιτήματος «{workflow.request.title}» — δεν εμφανίζεται στα Workflows του πελάτη.</p>
      ) : (
        <Field label="Πελάτες" htmlFor="wf-customers">
          <CustomersField id="wf-customers" value={customers} onChange={setCustomers} />
        </Field>
      )}
      <Field label={isNew ? 'Αιτιολογία' : 'Γιατί γίνεται η αλλαγή;'} htmlFor="wf-reason">
        <input
          id="wf-reason"
          className="input"
          placeholder={isNew ? 'Προαιρετικό' : undefined}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required={!isNew}
        />
      </Field>
    </Sheet>
  );
}

/** Νέο βήμα, ή επεξεργασία υπάρχοντος (όνομα, σειρά, σημειώσεις) όταν δίνεται `step`. */
export function StepSheet({
  workflowId,
  steps,
  step,
  onClose,
}: {
  workflowId: number;
  steps: Pick<WorkflowStep, 'order'>[];
  step?: Pick<WorkflowStep, 'id' | 'name' | 'order' | 'description' | 'shape' | 'color'>;
  onClose: () => void;
}) {
  const invalidate = useInvalidateWorkflow();
  const isNew = !step;
  const nextOrder = steps.length ? Math.max(...steps.map((s) => s.order)) + 1 : 0;
  const [name, setName] = useState(step?.name ?? '');
  const [order, setOrder] = useState(String(step?.order ?? nextOrder));
  const [description, setDescription] = useState(step?.description ?? '');
  const [shape, setShape] = useState<StepShape | 'auto'>(step?.shape ?? 'auto');
  const [color, setColor] = useState<StepColor | null>(step?.color ?? null);
  const [reason, setReason] = useState('');
  const orderNum = Number(order);
  const orderValid = order.trim() !== '' && Number.isInteger(orderNum);
  // αιτιολογία μόνο όταν αλλάζει περιεχόμενο· σχήμα/χρώμα είναι εμφάνιση
  const contentChanged =
    !isNew && (name.trim() !== step.name || orderNum !== step.order || description.trim() !== (step.description ?? ''));
  const lookChanged = !isNew && ((shape === 'auto' ? null : shape) !== step.shape || color !== step.color);

  const m = useMutation({
    mutationFn: () =>
      isNew
        ? api<WorkflowStep>(`/workflows/${workflowId}/steps`, {
            method: 'POST',
            body: {
              name: name.trim(),
              order: orderNum,
              description: description.trim() || undefined,
              shape: shape === 'auto' ? undefined : shape,
              color: color ?? undefined,
            },
          })
        : api<WorkflowStep>(`/workflows/${workflowId}/steps/${step.id}`, {
            method: 'PATCH',
            body: {
              ...(contentChanged ? { name: name.trim(), order: orderNum, description: description.trim(), reason: reason.trim() } : {}),
              ...(lookChanged ? { shape: shape === 'auto' ? null : shape, color } : {}),
            },
          }),
    onSuccess: () => {
      invalidate(workflowId);
      onClose();
    },
  });

  return (
    <Sheet
      title={isNew ? 'Νέο βήμα' : 'Επεξεργασία βήματος'}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={isNew ? 'Προσθήκη' : 'Αποθήκευση'}
      submitDisabled={!name.trim() || !orderValid || (!isNew && (!(contentChanged || lookChanged) || (contentChanged && !reason.trim())))}
      busy={m.isPending}
      error={m.error}
    >
      <div className="form-grid form-grid-wide-first">
        <Field label="Όνομα" htmlFor="step-name">
          <input id="step-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus={isNew} required />
        </Field>
        <Field label="Σειρά" htmlFor="step-order" hint="Μικρότερο = νωρίτερα.">
          <input id="step-order" className="input" type="number" step={1} value={order} onChange={(e) => setOrder(e.target.value)} />
        </Field>
      </div>
      <Field
        label="Σημειώσεις"
        htmlFor="step-notes"
        hint="Πώς αλλάζει η κατάσταση (manual, Rule myClaim, web service), τι endpoint καλείται κ.λπ."
      >
        <textarea id="step-notes" className="input" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Σχήμα στο διάγραμμα" hint="«Αυτόματο»: από τις μεταβάσεις (αρχή/τέλος, βήμα, απόφαση).">
        <Segmented
          label="Σχήμα"
          value={shape}
          options={[{ value: 'auto' as const, label: 'Αυτόματο' }, ...STEP_SHAPES]}
          onChange={setShape}
        />
      </Field>
      <Field label="Χρώμα">
        <div className="swatches" role="radiogroup" aria-label="Χρώμα">
          <button
            type="button"
            role="radio"
            aria-checked={color === null}
            className={`swatch swatch-default${color === null ? ' active' : ''}`}
            title="Προεπιλογή"
            onClick={() => setColor(null)}
          />
          {STEP_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={color === c.value}
              className={`swatch wf-color-${c.value}${color === c.value ? ' active' : ''}`}
              title={c.label}
              aria-label={c.label}
              onClick={() => setColor(c.value)}
            />
          ))}
        </div>
      </Field>
      {contentChanged && (
        <Field label="Γιατί γίνεται η αλλαγή;" htmlFor="step-reason">
          <input id="step-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
        </Field>
      )}
    </Sheet>
  );
}

/** «Α, Β» → ['Α', 'Β'] */
const parseRoles = (s: string) => s.split(',').map((r) => r.trim()).filter(Boolean);

function RolesField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Ρόλοι" htmlFor="tr-roles" hint="Προαιρετικό. Ποιοι μπορούν να δώσουν την επόμενη κατάσταση, χωρισμένοι με κόμμα.">
      <input
        id="tr-roles"
        className="input"
        placeholder="π.χ. Πραγματογνώμονας, Συνεργείο"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** Αλλαγή ρόλων σε υπάρχουσα μετάβαση. */
export function TransitionRolesSheet({
  workflowId,
  transition,
  onClose,
}: {
  workflowId: number;
  transition: { id: number; from: string; to: string; roles: string[] };
  onClose: () => void;
}) {
  const invalidate = useInvalidateWorkflow();
  const [roles, setRoles] = useState(transition.roles.join(', '));
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api(`/workflows/${workflowId}/transitions/${transition.id}`, {
        method: 'PATCH',
        body: { roles: parseRoles(roles), reason: reason.trim() },
      }),
    onSuccess: () => {
      invalidate(workflowId);
      onClose();
    },
  });
  const changed = parseRoles(roles).join(',') !== transition.roles.join(',');
  return (
    <Sheet
      title="Ρόλοι μετάβασης"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitDisabled={!changed || !reason.trim()}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note">
        {transition.from} → {transition.to}
      </p>
      <RolesField value={roles} onChange={setRoles} />
      <Field label="Γιατί γίνεται η αλλαγή;" htmlFor="tr-reason">
        <input id="tr-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Field>
    </Sheet>
  );
}

export function TransitionSheet({ workflowId, steps, onClose }: { workflowId: number; steps: WorkflowStep[]; onClose: () => void }) {
  const invalidate = useInvalidateWorkflow();
  const [from, setFrom] = useState(steps[0]?.id ?? 0);
  const [to, setTo] = useState(steps[1]?.id ?? steps[0]?.id ?? 0);
  const [label, setLabel] = useState('');
  const [roles, setRoles] = useState('');

  const m = useMutation({
    mutationFn: () =>
      api(`/workflows/${workflowId}/transitions`, {
        method: 'POST',
        body: { fromStepId: from, toStepId: to, label: label.trim() || undefined, roles: parseRoles(roles) },
      }),
    onSuccess: () => {
      invalidate(workflowId);
      onClose();
    },
  });

  const stepSelect = (id: string, value: number, set: (v: number) => void) => (
    <select id={id} className="select" value={value} onChange={(e) => set(Number(e.target.value))}>
      {steps.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );

  return (
    <Sheet
      title="Νέα μετάβαση"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Προσθήκη"
      submitDisabled={!from || !to}
      busy={m.isPending}
      error={m.error}
    >
      <div className="form-grid">
        <Field label="Από" htmlFor="tr-from">
          {stepSelect('tr-from', from, setFrom)}
        </Field>
        <Field label="Προς" htmlFor="tr-to">
          {stepSelect('tr-to', to, setTo)}
        </Field>
      </div>
      <Field label="Ετικέτα" htmlFor="tr-label" hint="Προαιρετικό, π.χ. «απόρριψη».">
        <input id="tr-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <RolesField value={roles} onChange={setRoles} />
    </Sheet>
  );
}

/** Επιβεβαίωση διαγραφής βήματος. */
export function DeleteStepSheet({
  workflowId,
  step,
  transitions,
  onClose,
  onDeleted,
}: {
  workflowId: number;
  step: { id: number; name: string; rulesetCount: number };
  transitions: number;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const invalidate = useInvalidateWorkflow();
  const m = useMutation({
    mutationFn: () => api(`/workflows/${workflowId}/steps/${step.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate(workflowId);
      onDeleted?.();
      onClose();
    },
  });
  return (
    <Sheet
      title="Διαγραφή βήματος"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Διαγραφή"
      submitVariant="danger"
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note">
        Θα διαγραφεί το βήμα <strong>«{step.name}»</strong>
        {transitions > 0 && <> μαζί με {transitions === 1 ? '1 μετάβαση' : `${transitions} μεταβάσεις`}</>}.
        {step.rulesetCount > 0 && (
          <> Τα rulesets που τρέχουν εδώ δεν σβήνονται· απλώς δεν θα συνδέονται πια με αυτό το βήμα.</>
        )}
      </p>
    </Sheet>
  );
}

/** Διαγραφή workflow. Για επιβεβαίωση ζητάει να γραφτεί το όνομά του. Τα rulesets / rules μένουν. */
export function DeleteWorkflowSheet({
  workflow,
  transitions,
  backTo,
  onClose,
}: {
  workflow: Pick<WorkflowDetail, 'id' | 'name' | 'steps' | 'customers'>;
  transitions: number;
  backTo: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => api(`/workflows/${workflow.id}`, { method: 'DELETE', body: { reason: reason.trim() } }),
    onSuccess: () => {
      navigate(backTo, { replace: true });
      onClose();
      // το workflow φαίνεται σε πελάτες, rulesets, λίστες και ιστορικό: ανανεώνονται όλα εκτός από το ίδιο
      // (δεν υπάρχει πια· η cache του φεύγει μόνη της, ενώ αν τη σβήναμε εδώ η σελίδα θα το ξαναζητούσε)
      qc.invalidateQueries({ predicate: (q) => !(q.queryKey[0] === 'workflow' && q.queryKey[1] === workflow.id) });
    },
  });
  const steps = workflow.steps.length;
  const customers = workflow.customers.length;
  return (
    <Sheet
      title={`Διαγραφή «${workflow.name}»;`}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Διαγραφή"
      submitVariant="danger"
      submitDisabled={confirm.trim() !== workflow.name.trim() || !reason.trim()}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note sheet-note-warn">
        Σβήνονται {steps === 1 ? 'το 1 βήμα' : `τα ${steps} βήματα`} και {transitions === 1 ? 'η 1 μετάβαση' : `οι ${transitions} μεταβάσεις`}
        {customers > 0 && <>, και αποσυνδέεται από {customers === 1 ? '1 πελάτη' : `${customers} πελάτες`}</>}. Δεν αναιρείται.
      </p>
      <p className="sheet-note">
        Τα rulesets και τα rules δεν σβήνονται· απλώς δεν συνδέονται πια με τα βήματά του. Το ιστορικό αλλαγών παραμένει.
      </p>
      <Field label="Γράψε το όνομα του workflow για επιβεβαίωση" htmlFor="wf-del-name">
        <input id="wf-del-name" className="input" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-autofocus required />
      </Field>
      <Field label="Γιατί διαγράφεται;" htmlFor="wf-del-reason">
        <input id="wf-del-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Field>
    </Sheet>
  );
}
