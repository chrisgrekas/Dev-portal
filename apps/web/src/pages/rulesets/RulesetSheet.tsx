import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { CustomerRef, Page, RuleListItem, RulesetDetail, RulesetRuleRef, RulesetStepRef, Workflow, WorkflowDetail } from '../../api/types';
import { CUSTOMER_TYPE_LABEL, CUSTOMER_TYPES } from '../../lib/format';
import { Chip, CustomersField, SearchPicker } from '../../components/Pickers';
import { Sheet } from '../../components/Sheet';
import { Field, Icon, IconButton } from '../../components/ui';
import { T } from '../../lib/i18n';
import { useEnvironments } from '../../lib/hooks';

type RuleRef = Pick<RulesetRuleRef, 'id' | 'name'>;

/** Rules που ανήκουν σε έναν από τους πελάτες (χωρίς πελάτες → όλα). */
const fetchRules = (customerIds: number[]) => (q: string) =>
  api<Page<RuleListItem>>('/rules', {
    query: { search: q || undefined, pageSize: 8, customerIds: customerIds.length ? customerIds.join(',') : undefined },
  }).then((r) => r.items);

/** Workflow statuses (βήματα) των workflows του πελάτη — χωρίς πελάτη, όλων. */
const fetchStatuses = (customerIds: number[]) => (q: string) =>
  api<RulesetStepRef[]>('/workflow-steps', {
    query: { search: q || undefined, pageSize: 30, customerIds: customerIds.length ? customerIds.join(',') : undefined },
  });

// Προτάσεις για τα πεδία της φόρμας «Set of rules» του myClaim — όλα ελεύθερο κείμενο
const SUGGEST = {
  triggerType: ['triggered by an event', 'triggered by a status change'],
  moment: ['before the action', 'after the action'],
  validFor: ['me'],
  library: ['Basic'],
  workflows: ['Apply to all workflows'],
  triggeringRoles: ['All available roles', ...CUSTOMER_TYPES.map((t) => CUSTOMER_TYPE_LABEL[t])],
};

/** Ελεύθερο κείμενο με προτάσεις (datalist). */
function SuggestInput({
  id,
  value,
  onChange,
  options,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  return (
    <>
      <input id={id} className="input" list={`${id}-opts`} value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id={`${id}-opts`}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </>
  );
}
const fetchWorkflows = (q: string) =>
  api<Page<Workflow>>('/workflows', { query: { search: q || undefined, pageSize: 8 } }).then((r) => r.items);

/** Rules με σειρά εκτέλεσης: προσθήκη, μετακίνηση πάνω/κάτω, αφαίρεση. */
function OrderedRulesField({
  value,
  onChange,
  customerIds,
}: {
  value: RuleRef[];
  onChange: (v: RuleRef[]) => void;
  customerIds: number[];
}) {
  // το ίδιο όνομα υπάρχει συχνά και στο test και στο prod: το περιβάλλον δείχνει ποιο είναι ποιο
  const envs = useEnvironments();
  const envNames = (ids: number[]) => ids.map((id) => envs.data?.find((e) => e.id === id)?.name).filter(Boolean).join(', ');
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <div className="multi-field">
      {value.length > 0 && (
        <ol className="order-list">
          {value.map((r, i) => (
            <li key={r.id}>
              <span className="order-no">{i + 1}</span>
              <span className="order-name mono">{r.name}</span>
              <IconButton icon="up" label="Πάνω" disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton icon="down" label="Κάτω" disabled={i === value.length - 1} onClick={() => move(i, 1)} />
              <IconButton icon="close" label="Αφαίρεση" onClick={() => onChange(value.filter((x) => x.id !== r.id))} />
            </li>
          ))}
        </ol>
      )}
      <SearchPicker
        // το κλειδί αλλάζει με τους πελάτες ώστε να μην έρχονται rules άλλου πελάτη από την cache
        queryKey={`rules:${customerIds.join(',')}`}
        fetch={fetchRules(customerIds)}
        getLabel={(r) => r.name}
        getSub={(r) => [envNames(r.environmentIds), r.description].filter(Boolean).join(' · ')}
        excludeIds={value.map((r) => r.id)}
        onPick={(r) => onChange([...value, { id: r.id, name: r.name }])}
        placeholder={customerIds.length ? 'Προσθήκη rule του πελάτη…' : 'Προσθήκη rule…'}
      />
    </div>
  );
}

/**
 * Workflow statuses (multi-select): αναζήτηση στα statuses των workflows του πελάτη.
 * Εναλλακτικά «ανά workflow»: επιλογή/δημιουργία workflow → toggle ή προσθήκη βημάτων του.
 */
function StatusesField({
  value,
  onChange,
  customerIds,
}: {
  value: RulesetStepRef[];
  onChange: (v: RulesetStepRef[]) => void;
  /** Ο πελάτης του ruleset — ένα νέο workflow από εδώ συνδέεται και με αυτόν */
  customerIds: number[];
}) {
  const qc = useQueryClient();
  const [newStep, setNewStep] = useState('');
  const [workflow, setWorkflow] = useState<{ id: number; name: string } | null>(null);
  // false = αναζήτηση status, true = επιλογή ανά workflow (και νέο workflow / βήμα)
  const [byWorkflow, setByWorkflow] = useState(false);
  const wf = useQuery({
    queryKey: ['workflow', workflow?.id],
    queryFn: () => api<WorkflowDetail>(`/workflows/${workflow!.id}`),
    enabled: workflow !== null,
  });
  const selected = new Set(value.map((s) => s.id));

  /** Νέο workflow από το πεδίο αναζήτησης (θέλει trigger· το συμπληρώνεις μετά στο workflow). */
  const createWorkflow = (wfName: string) =>
    api<Workflow>('/workflows', {
      method: 'POST',
      body: { name: wfName.trim(), trigger: 'Ορίζεται αργότερα', customerIds, reason: 'Δημιουργήθηκε από φόρμα ruleset' },
    }).then((w) => {
      qc.invalidateQueries({ queryKey: ['workflows'] });
      return w;
    });

  /** Νέο βήμα στο τέλος του επιλεγμένου workflow — επιλέγεται αμέσως. */
  const addStep = useMutation({
    mutationFn: (stepName: string) =>
      api<{ id: number; name: string }>(`/workflows/${workflow!.id}/steps`, {
        method: 'POST',
        body: { name: stepName, order: wf.data?.steps.length ?? 0 },
      }),
    onSuccess: (step) => {
      onChange([...value, { id: step.id, name: step.name, workflow: workflow! }]);
      setNewStep('');
      qc.invalidateQueries({ queryKey: ['workflow', workflow!.id] });
    },
  });

  return (
    <div className="multi-field">
      {value.length > 0 && (
        <div className="chips">
          {value.map((s) => (
            <Chip key={s.id} onRemove={() => onChange(value.filter((x) => x.id !== s.id))}>
              <span className="chip-muted">{s.workflow.name} ›</span> {s.name}
            </Chip>
          ))}
        </div>
      )}
      {workflow ? (
        <div className="step-chooser">
          <div className="step-chooser-head">
            <span>{workflow.name}</span>
            <span className="step-chooser-actions">
              <button type="button" className="link-btn" onClick={() => setWorkflow(null)}>
                <T>Άλλο workflow</T>
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setWorkflow(null);
                  setByWorkflow(false);
                }}
              >
                <T>Τέλος</T>
              </button>
            </span>
          </div>
          {wf.isPending ? (
            <div className="field-hint">Φόρτωση…</div>
          ) : wf.isError ? (
            <div className="field-hint">Σφάλμα φόρτωσης βημάτων.</div>
          ) : wf.data.steps.length === 0 ? (
            <div className="field-hint">Το workflow δεν έχει βήματα.</div>
          ) : (
            <div className="toggle-chips">
              {wf.data.steps.map((s) => {
                const on = selected.has(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className="toggle-chip"
                    aria-pressed={on}
                    onClick={() =>
                      onChange(on ? value.filter((x) => x.id !== s.id) : [...value, { id: s.id, name: s.name, workflow }])
                    }
                  >
                    {on && <Icon name="check" size={13} />}
                    {s.name}
                  </button>
                );
              })}
            </div>
          )}
          {wf.isSuccess && (
            <div className="step-add">
              <input
                className="input"
                placeholder="Νέο βήμα…"
                value={newStep}
                onChange={(e) => setNewStep(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault(); // όχι submit της φόρμας του ruleset
                    if (newStep.trim()) addStep.mutate(newStep.trim());
                  }
                }}
              />
              <button
                type="button"
                className="link-btn"
                disabled={!newStep.trim() || addStep.isPending}
                onClick={() => addStep.mutate(newStep.trim())}
              >
                <T>Προσθήκη βήματος</T>
              </button>
            </div>
          )}
          {addStep.isError && <div className="field-hint">Δεν προστέθηκε το βήμα.</div>}
        </div>
      ) : byWorkflow ? (
        <>
          <SearchPicker
            queryKey="workflows"
            fetch={fetchWorkflows}
            getLabel={(w) => w.name}
            getSub={(w) => w.description}
            onPick={(w) => setWorkflow({ id: w.id, name: w.name })}
            onCreate={createWorkflow}
            createLabel={(q) => <>Νέο workflow «{q}»</>}
            placeholder="Επίλεξε ή δημιούργησε workflow…"
          />
          <button type="button" className="link-btn" onClick={() => setByWorkflow(false)}>
            <T>← Αναζήτηση status</T>
          </button>
        </>
      ) : (
        <>
          <SearchPicker
            // το κλειδί αλλάζει με τον πελάτη ώστε να μην έρχονται statuses άλλου πελάτη από την cache
            queryKey={`statuses:${customerIds.join(',')}`}
            fetch={fetchStatuses(customerIds)}
            getLabel={(st) => st.name}
            getSub={(st) => st.workflow.name}
            excludeIds={value.map((x) => x.id)}
            onPick={(st) => onChange([...value, st])}
            placeholder={customerIds.length ? 'Προσθήκη status του πελάτη…' : 'Προσθήκη status…'}
          />
          <button type="button" className="link-btn" onClick={() => setByWorkflow(true)}>
            <T>Ανά workflow / νέο workflow ή βήμα…</T>
          </button>
        </>
      )}
    </div>
  );
}

export function RulesetSheet({
  ruleset,
  onClose,
  initialSteps = [],
  initialCustomers = [],
  customerContext,
}: {
  ruleset?: RulesetDetail;
  onClose: () => void;
  initialSteps?: RulesetStepRef[];
  /** Πελάτες απευθείας (π.χ. όταν δημιουργείται από τη σελίδα πελάτη) */
  initialCustomers?: CustomerRef[];
  customerContext?: string;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isNew = !ruleset;
  const [name, setName] = useState(ruleset?.name ?? '');
  const [description, setDescription] = useState(ruleset?.description ?? '');
  const [trigger, setTrigger] = useState(ruleset?.trigger ?? '');
  const [customers, setCustomers] = useState<CustomerRef[]>(ruleset?.customers ?? initialCustomers);
  const [rules, setRules] = useState<RuleRef[]>(ruleset?.rules ?? []);
  const [steps, setSteps] = useState<RulesetStepRef[]>(ruleset?.steps ?? initialSteps);
  const envs = useEnvironments();
  const [environmentId, setEnvironmentId] = useState<number | null>(ruleset?.environmentId ?? null);
  const [reason, setReason] = useState('');
  const [myclaimId, setMyclaimId] = useState(ruleset?.myclaimId ?? '');
  // ---- myClaim «Set of rules» (ελεύθερο κείμενο· στο νέο ruleset οι συνήθεις τιμές του myClaim) ----
  const init = (v: string | null | undefined, dflt: string) => (ruleset ? (v ?? '') : dflt);
  const [network, setNetwork] = useState(init(ruleset?.network, ''));
  const [triggerType, setTriggerType] = useState(
    init(ruleset?.triggerType, initialSteps.length ? 'triggered by a status change' : 'triggered by an event'),
  );
  const [moment, setMoment] = useState(init(ruleset?.moment, 'before the action'));
  const [validFor, setValidFor] = useState(init(ruleset?.validFor, 'me'));
  const [library, setLibrary] = useState(init(ruleset?.library, 'Basic'));
  const [workflowsText, setWorkflowsText] = useState(init(ruleset?.workflows, initialSteps.length ? '' : 'Apply to all workflows'));
  const [triggeringRoles, setTriggeringRoles] = useState(init(ruleset?.triggeringRoles, 'All available roles'));
  const [clearTrafficLight, setClearTrafficLight] = useState(ruleset?.clearTrafficLight ?? false);
  const [relevantForInvoicing, setRelevantForInvoicing] = useState(ruleset?.relevantForInvoicing ?? false);
  const [automatic, setAutomatic] = useState(ruleset?.automatic ?? false);
  const [applyOnlyOnValidStatus, setApplyOnlyOnValidStatus] = useState(ruleset?.applyOnlyOnValidStatus ?? false);
  const customerIds = customers.map((c) => c.id);

  const m = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        description: description.trim() || (isNew ? undefined : ''),
        trigger: trigger.trim() || (isNew ? undefined : ''),
        customerIds: customers.map((c) => c.id),
        ruleIds: rules.map((r) => r.id),
        stepIds: steps.map((s) => s.id),
        environmentId,
        myclaimId,
        network,
        triggerType,
        moment,
        validFor,
        library,
        workflows: workflowsText,
        triggeringRoles,
        clearTrafficLight,
        relevantForInvoicing,
        automatic,
        applyOnlyOnValidStatus,
        reason: reason.trim() || undefined,
      };
      return isNew
        ? api<RulesetDetail>('/rulesets', { method: 'POST', body })
        : api<RulesetDetail>(`/rulesets/${ruleset.id}`, { method: 'PATCH', body });
    },
    onSuccess: (rs) => {
      qc.setQueryData(['ruleset', rs.id], rs);
      qc.invalidateQueries({ queryKey: ['rulesets'] });
      qc.invalidateQueries({ queryKey: ['rule'] });
      qc.invalidateQueries({ queryKey: ['workflow'] });
      qc.invalidateQueries({ queryKey: ['customer'] });
      qc.invalidateQueries({ queryKey: ['changelog'] });
      if (isNew) navigate(`/rulesets/${rs.id}${customerContext ? `?c=${customerContext}` : ''}`);
      else onClose();
    },
  });

  return (
    <Sheet
      title={isNew ? 'Νέο ruleset' : 'Επεξεργασία ruleset'}
      size="lg"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={isNew ? 'Δημιουργία' : 'Αποθήκευση'}
      submitDisabled={!name.trim() || (!isNew && !reason.trim())}
      busy={m.isPending}
      error={m.error}
    >
      <div className="form-grid">
        <Field label="Name of set of rules" htmlFor="rs-name">
          <input id="rs-name" className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus={isNew} required />
        </Field>
        <Field label="Πελάτης" htmlFor="rs-customers" hint="Από τα rules του διαλέγεις παρακάτω.">
          <CustomersField id="rs-customers" value={customers} onChange={setCustomers} />
        </Field>
        <Field label="Network" htmlFor="rs-network">
          <input id="rs-network" className="input" placeholder="π.χ. DAT Hellas" value={network} onChange={(e) => setNetwork(e.target.value)} />
        </Field>
        <Field label="Trigger" htmlFor="rs-trigger-type">
          <SuggestInput id="rs-trigger-type" value={triggerType} onChange={setTriggerType} options={SUGGEST.triggerType} />
        </Field>
        <Field label="Valid for" htmlFor="rs-valid-for">
          <SuggestInput id="rs-valid-for" value={validFor} onChange={setValidFor} options={SUGGEST.validFor} />
        </Field>
        <Field label="Moment" htmlFor="rs-moment">
          <SuggestInput id="rs-moment" value={moment} onChange={setMoment} options={SUGGEST.moment} />
        </Field>
        <Field label="Rule set library" htmlFor="rs-library">
          <SuggestInput id="rs-library" value={library} onChange={setLibrary} options={SUGGEST.library} />
        </Field>
        <Field label="myClaim ID" htmlFor="rs-myclaim">
          <input id="rs-myclaim" className="input mono" placeholder="Προαιρετικό" value={myclaimId} onChange={(e) => setMyclaimId(e.target.value)} />
        </Field>
        <Field label="Περιβάλλον" htmlFor="rs-env">
          <select id="rs-env" className="select" value={environmentId ?? ''} onChange={(e) => setEnvironmentId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">—</option>
            {envs.data?.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field label="Workflows" htmlFor="rs-workflows">
        <SuggestInput id="rs-workflows" value={workflowsText} onChange={setWorkflowsText} options={SUGGEST.workflows} />
      </Field>
      <Field label="Triggering roles" htmlFor="rs-roles">
        <SuggestInput id="rs-roles" value={triggeringRoles} onChange={setTriggeringRoles} options={SUGGEST.triggeringRoles} />
      </Field>

      <label className="check-row">
        <input type="checkbox" checked={clearTrafficLight} onChange={(e) => setClearTrafficLight(e.target.checked)} />
        <span>Clear traffic light before applying this set of rules</span>
      </label>
      <label className="check-row">
        <input type="checkbox" checked={relevantForInvoicing} onChange={(e) => setRelevantForInvoicing(e.target.checked)} />
        <span>Relevant for invoicing</span>
      </label>

      <Field
        label="Rules"
        hint={
          customers.length
            ? 'Μόνο rules του πελάτη. Εκτελούνται με αυτή τη σειρά.'
            : 'Διάλεξε πρώτα πελάτη για να βλέπεις μόνο τα rules του. Εκτελούνται με αυτή τη σειρά.'
        }
      >
        <OrderedRulesField value={rules} onChange={setRules} customerIds={customerIds} />
      </Field>
      <Field label="Περιγραφή" htmlFor="rs-desc">
        <textarea id="rs-desc" className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field
        label="Workflow statuses"
        hint={
          <>
            <span className="badge-linked">
              <Icon name="check" size={12} /> Αυτόματη σύνδεση
            </span>{' '}
            Τα statuses που διαλέγεις συνδέονται αυτόματα με το workflow — το ruleset εμφανίζεται στο βήμα.
          </>
        }
      >
        <StatusesField value={steps} onChange={setSteps} customerIds={customerIds} />
      </Field>
      <label className="check-row">
        <input type="checkbox" checked={applyOnlyOnValidStatus} onChange={(e) => setApplyOnlyOnValidStatus(e.target.checked)} />
        <span>Apply the set of rules only if the order has a valid status</span>
      </label>
      <Field label="Event" htmlFor="rs-trigger" hint="Προαιρετικό — event που δεν είναι status, π.χ. onSave, onUpload.">
        <input id="rs-trigger" className="input" placeholder="π.χ. onUpload" value={trigger} onChange={(e) => setTrigger(e.target.value)} />
      </Field>
      <label className="check-row">
        <input type="checkbox" checked={automatic} onChange={(e) => setAutomatic(e.target.checked)} />
        <span>Αυτόματα</span>
      </label>
      <Field label={isNew ? 'Αιτιολογία' : 'Γιατί γίνεται η αλλαγή;'} htmlFor="rs-reason">
        <input
          id="rs-reason"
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
