import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import type { CustomerRef, MyclaimImportItem, MyclaimImportPlan, MyclaimImportRuleset, MyclaimImportWorkflow } from '../../api/types';
import { Sheet } from '../../components/Sheet';
import { Badge, Button, Field, Segmented } from '../../components/ui';
import { formatDateTime } from '../../lib/format';
import { myclaimBookmarklet } from '../../lib/myclaimExport';
import { myclaimTransferBookmarklet } from '../../lib/myclaimTransfer';

const MAX_BYTES = 5 * 1024 * 1024; // ίδιο με το όριο του API
const canImport = (i: MyclaimImportItem) => i.status === 'new' || i.status === 'changed';

const GROUPS: [string, MyclaimImportItem['status']][] = [
  ['νέα', 'new'],
  ['με αλλαγές', 'changed'],
  ['δεν μπορούν να περάσουν', 'error'],
  ['χωρίς αλλαγές', 'same'],
];
const ids = (items: MyclaimImportItem[]) => items.filter(canImport).map((i) => i.myclaimId);
const targetsText = (t: Map<string, string>) => [...t].map(([id, to]) => `${id}:${to}`).join(',');
/** Τι ενημερώνεται: όλα ή μόνο ένα είδος */
type Scope = 'all' | 'rules' | 'rulesets' | 'workflows';
/** νέα rules του αρχείου που χρειάζονται τα επιλεγμένα rulesets */
const needsOf = (rulesets: MyclaimImportRuleset[], chosen: Set<string>) => new Set(rulesets.filter((r) => chosen.has(r.myclaimId)).flatMap((r) => r.needs));
/** workflows του αρχείου που χρειάζονται τα επιλεγμένα rulesets για να συνδεθούν */
const workflowsOf = (rulesets: MyclaimImportRuleset[], chosen: Set<string>) =>
  new Set(rulesets.filter((r) => chosen.has(r.myclaimId)).flatMap((r) => r.needsWorkflows));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** Rules, workflows και rulesets του πελάτη από το αρχείο του σελιδοδείκτη: αρχείο → προεπισκόπηση (δεν γράφει τίποτα) → επιλογή → εισαγωγή. */
export function MyclaimImportSheet({ customer, onClose }: { customer: CustomerRef; onClose: () => void }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<MyclaimImportPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedRulesets, setSelectedRulesets] = useState<Set<string>>(new Set());
  // workflows: ποια περνούν και πού (υπάρχον workflow του πελάτη ή «new»). Κάθε αλλαγή ξαναφέρνει προεπισκόπηση,
  // γιατί από αυτά εξαρτάται με ποια statuses θα συνδεθούν τα rulesets.
  const [selectedWorkflows, setSelectedWorkflows] = useState<Set<string>>(new Set());
  const [targets, setTargets] = useState<Map<string, string>>(new Map());
  const [reason, setReason] = useState('Εισαγωγή από myClaim');
  const [fileError, setFileError] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>('all');

  const form = (f: File, fields: Record<string, string> = {}) => {
    const body = new FormData();
    for (const [k, v] of Object.entries({ customerNumber: customer.customerNumber, ...fields })) body.append(k, v);
    body.append('file', f);
    return body;
  };
  const preview = useMutation({
    mutationFn: (v: { f: File; workflows?: Set<string>; targets?: Map<string, string> }) =>
      api<MyclaimImportPlan>('/rules/myclaim-import/preview', {
        method: 'POST',
        body: form(v.f, v.workflows ? { selectedWorkflows: [...v.workflows].join(','), workflowTargets: targetsText(v.targets!) } : {}),
      }),
    onSuccess: (p, v) => {
      // πρώτη προεπισκόπηση: όλα επιλεγμένα· μετά κρατάμε τις επιλογές, όσες ισχύουν ακόμα
      const keep = (all: string[], old: Set<string>) => new Set(v.workflows ? all.filter((id) => old.has(id)) : all);
      setPlan(p);
      setSelected(keep(ids(p.items), selected));
      setSelectedRulesets(keep(ids(p.rulesets), selectedRulesets));
      setSelectedWorkflows(keep(ids(p.workflows), selectedWorkflows));
      setTargets(new Map(p.workflows.map((w) => [w.myclaimId, w.target ? String(w.target.id) : 'new'])));
    },
  });
  const apply = useMutation({
    mutationFn: () =>
      api<{ created: number; updated: number }>('/rules/myclaim-import', {
        method: 'POST',
        body: form(file!, { token: plan!.token, selected: [...selected].join(','), selectedRulesets: [...selectedRulesets].join(','),
          selectedWorkflows: [...selectedWorkflows].join(','),
          workflowTargets: targetsText(targets),
          reason: reason.trim(),
        }),
      }),
    onSuccess: () => {
      for (const key of ['customer', 'rule', 'rules', 'changelog', 'ruleset', 'rulesets', 'workflow', 'workflows']) qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setPlan(null); // άλλαξε στο μεταξύ → νέα προεπισκόπηση
    },
  });

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = ''; // για να ξαναδιαλέξεις το ίδιο αρχείο
    if (!f) return;
    setPlan(null);
    setFile(null);
    setFileError(null);
    setScope('all');
    preview.reset();
    apply.reset();
    if (f.size > MAX_BYTES) return setFileError('Το αρχείο ξεπερνά τα 5MB.');
    setFile(f);
    preview.mutate({ f });
  };
  // ένα ruleset δεν περνά χωρίς τα νέα rules του: η επιλογή του τα φέρνει μαζί, και αν βγει ένα rule βγαίνει και το ruleset
  const toggleRule = (id: string) => {
    const next = new Set(selected);
    if (next.delete(id)) {
      const blocked = new Set(plan!.rulesets.filter((r) => r.needs.includes(id)).map((r) => r.myclaimId));
      setSelectedRulesets(new Set([...selectedRulesets].filter((r) => !blocked.has(r))));
    } else next.add(id);
    setSelected(next);
  };
  // και τα workflows που φέρνουν τα βήματά του: χωρίς αυτά δεν συνδέεται (νέα προεπισκόπηση)
  const toggleRuleset = (r: MyclaimImportRuleset) => {
    const next = new Set(selectedRulesets);
    const adding = !next.delete(r.myclaimId);
    if (adding) {
      next.add(r.myclaimId);
      setSelected(new Set([...selected, ...r.needs]));
    }
    // μόνο rulesets: περνούν μόνο τα rules και workflows που χρειάζονται τα επιλεγμένα
    if (scope === 'rulesets') setSelected(needsOf(plan!.rulesets, next));
    setSelectedRulesets(next);
    const workflows =
      scope === 'rulesets' ? workflowsOf(plan!.rulesets, next) : new Set([...selectedWorkflows, ...(adding ? r.needsWorkflows : [])]);
    if (!sameSet(workflows, selectedWorkflows)) rerun(workflows, targets);
  };
  /** workflows που χρειάζεται το ruleset και δεν είναι επιλεγμένα */
  const missingWorkflows = (r: MyclaimImportRuleset) => r.needsWorkflows.filter((id) => !selectedWorkflows.has(id));
  const workflowName = (id: string) => plan?.workflows.find((w) => w.myclaimId === id)?.name ?? id;

  const rerun = (workflows: Set<string>, next: Map<string, string>) => {
    setSelectedWorkflows(workflows);
    setTargets(next);
    preview.mutate({ f: file!, workflows, targets: next });
  };
  const toggleWorkflow = (w: MyclaimImportWorkflow) => {
    const next = new Set(selectedWorkflows);
    if (!next.delete(w.myclaimId)) next.add(w.myclaimId);
    rerun(next, targets);
  };
  const retarget = (w: MyclaimImportWorkflow, to: string) => rerun(selectedWorkflows, new Map(targets).set(w.myclaimId, to));

  /** Επιλέγει όλα όσα περνούν στο scope (και τίποτα έξω από αυτό) */
  const select = (s: Scope, on = true) => {
    if (!plan) return;
    // και όσα rulesets περνούν μόνο αν έρθει μαζί κάποιο workflow
    const rulesets = new Set(
      on && (s === 'all' || s === 'rulesets') ? [...ids(plan.rulesets), ...plan.rulesets.filter((r) => r.needsWorkflows.length).map((r) => r.myclaimId)] : [],
    );
    setSelectedRulesets(rulesets);
    setSelected(on && (s === 'all' || s === 'rules') ? new Set(ids(plan.items)) : s === 'rulesets' ? needsOf(plan.rulesets, rulesets) : new Set());
    const workflows = new Set(
      on && (s === 'all' || s === 'workflows') ? ids(plan.workflows) : s === 'rulesets' ? [...workflowsOf(plan.rulesets, rulesets)] : [],
    );
    // τα workflows αλλάζουν τα βήματα των rulesets: νέα προεπισκόπηση μόνο όταν αλλάζουν
    if (!sameSet(workflows, selectedWorkflows)) rerun(workflows, targets);
  };
  const chooseScope = (s: Scope) => {
    setScope(s);
    select(s);
  };
  const shows = (s: Scope) => scope === 'all' || scope === s;

  const available = plan
    ? (shows('rules') ? ids(plan.items).length : 0) + (shows('rulesets') ? ids(plan.rulesets).length : 0) + (shows('workflows') ? ids(plan.workflows).length : 0)
    : 0;
  const count = selected.size + selectedRulesets.size + selectedWorkflows.size;
  const allChosen =
    !!plan &&
    (!shows('rules') || selected.size === ids(plan.items).length) &&
    (!shows('rulesets') || selectedRulesets.size === ids(plan.rulesets).length) &&
    (!shows('workflows') || selectedWorkflows.size === ids(plan.workflows).length);
  // μόνο rulesets: rules που περνούν μαζί, γιατί δεν υπάρχουν ακόμα στο portal
  const tagAlong = scope === 'rulesets' && plan ? plan.items.filter((i) => selected.has(i.myclaimId)) : [];
  const tagAlongWorkflows = scope === 'rulesets' ? [...selectedWorkflows].map(workflowName) : [];
  const list = <T extends MyclaimImportItem>(
    kind: string,
    items: T[],
    chosen: Set<string>,
    toggle: (i: T) => void,
    size: (i: T) => string,
    extra?: (i: T) => ReactNode,
    /** επιλέγεται και χωρίς δικές του αλλαγές (π.χ. ruleset που συνδέεται μόνο αν έρθει μαζί workflow) */
    selectable?: (i: T) => boolean,
  ) =>
    GROUPS.map(([title, status]) => {
      const group = items.filter((i) => i.status === status);
      if (!group.length) return null;
      return (
        <section key={kind + status}>
          <h3>
            {kind} {title} <span className="segmented-count">{group.length}</span>
          </h3>
          <div className="mc-items">
            {group.map((i) => (
              <label key={i.myclaimId} className="check-row">
                {(canImport(i) || selectable?.(i)) && (
                  <input type="checkbox" checked={chosen.has(i.myclaimId)} disabled={preview.isPending} onChange={() => toggle(i)} />
                )}
                <span>
                  {i.name || i.myclaimId} {!i.active && <Badge>ανενεργό</Badge>}
                  <span className="field-hint mc-detail">{[`myClaim ${i.myclaimId}`, size(i), ...i.changes].join(' · ')}</span>
                  {extra?.(i)}
                  {i.notes.map((n, k) => (
                    <span key={k} className="field-hint mc-detail mc-note">
                      {n}
                    </span>
                  ))}
                </span>
              </label>
            ))}
          </div>
        </section>
      );
    });

  return (
    <Sheet
      title={`Εισαγωγή από myClaim: ${customer.name}`}
      size="lg"
      onClose={onClose}
      onSubmit={() => (plan ? apply.mutate() : file && preview.mutate({ f: file }))}
      submitLabel={plan ? `Εισαγωγή (${count})` : 'Προεπισκόπηση'}
      submitDisabled={plan ? !count || !reason.trim() : !file}
      busy={preview.isPending || apply.isPending}
      error={apply.error ?? preview.error}
    >
      {!plan && (
        <ol className="mc-steps">
          <li>
            Σύρε αυτό το κουμπί στη γραμμή σελιδοδεικτών (μία φορά μόνο):{' '}
            {/* το href μπαίνει με ref: το React δεν θέλει javascript: links. Το κλικ εδώ δεν κάνει τίποτα, μόνο το σύρσιμο. */}
            <a className="mc-bookmarklet" ref={(a) => a?.setAttribute('href', myclaimBookmarklet())} onClick={(e) => e.preventDefault()}>
              Εξαγωγή από myClaim
            </a>
          </li>
          <li>Στο myClaim (παραγωγή ή gold), με τον λογαριασμό του σωστού πελάτη, άνοιξε τη λίστα Rules και πάτησε τον σελιδοδείκτη.</li>
          <li>
            Δώσε τον αριθμό <span className="mono">{customer.customerNumber}</span> και διάλεξε εδώ το αρχείο που θα κατέβει.
          </li>
        </ol>
      )}
      {!plan && (
        <p className="sheet-note">
          Το αρχείο γράφει από ποιο myClaim ήρθε: το gold.dat.de πάει στο περιβάλλον test και το www.dat.de στο prod, χωριστά.{' '}
          Το αρχείο περιέχει τα rules όπως είναι στο myClaim, μαζί με τυχόν κωδικούς και κλειδιά. Σβήσ' το από τις Λήψεις μετά την εισαγωγή.
        </p>
      )}
      {!plan && (
        <div className="sheet-note">
          <strong>Μεταφορά από το ένα myClaim στο άλλο:</strong> σύρε και αυτό το κουμπί στη γραμμή σελιδοδεικτών:{' '}
          <a className="mc-bookmarklet" ref={(a) => a?.setAttribute('href', myclaimTransferBookmarklet())} onClick={(e) => e.preventDefault()}>
            Μεταφορά myClaim
          </a>{' '}
          Κάνε εξαγωγή από το ένα (παραγωγή ή gold), άνοιξε τη «Διαχείριση κανόνων» στο άλλο, πάτησέ τον και διάλεξε το αρχείο. Γράφει εκεί που τον πατάς. Βλέπεις τις διαφορές και εγκρίνεις URLs, κλειδιά και παραλήπτες πριν γραφτεί οτιδήποτε.
        </div>
      )}
      <div className="wf-import-tools">
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={onFile} />
        <Button variant="secondary" size="sm" disabled={apply.isPending || preview.isPending} onClick={() => fileRef.current?.click()}>
          {file ? 'Άλλο αρχείο' : 'Επιλογή αρχείου'}
        </Button>
        {file && <span className="field-hint">{file.name}</span>}
      </div>
      {fileError && (
        <div className="form-error" role="alert">
          {fileError}
        </div>
      )}

      {plan && (
        <>
          <p className={`sheet-note${plan.environment === 'test' ? ' sheet-note-warn' : ''}`}>
            {plan.environment === 'test'
              ? 'Περιβάλλον: test (gold.dat.de). Ό,τι έχει έρθει από την παραγωγή δεν αλλάζει.'
              : 'Περιβάλλον: prod (www.dat.de). Ό,τι έχει έρθει από το δοκιμαστικό δεν αλλάζει.'}
          </p>
          {plan.exportedAt && !Number.isNaN(Date.parse(plan.exportedAt)) && <p className="sheet-note">Εξαγωγή: {formatDateTime(plan.exportedAt)}</p>}
          {plan.warnings.length > 0 && (
            <div className="form-error" role="alert">
              Η εξαγωγή δεν ήταν πλήρης:
              <ul className="wf-import-list">
                {plan.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {ids(plan.items).length + ids(plan.rulesets).length + ids(plan.workflows).length > 0 && (
            <div className="mc-scope">
              <span className="field-hint">Τι ενημερώνεται</span>
              <Segmented<Scope>
                label="Τι ενημερώνεται"
                value={scope}
                onChange={chooseScope}
                options={[
                  { value: 'all', label: 'Όλα' },
                  { value: 'rules', label: <>Rules <span className="segmented-count">{ids(plan.items).length}</span></> },
                  { value: 'rulesets', label: <>Rulesets <span className="segmented-count">{ids(plan.rulesets).length}</span></> },
                  { value: 'workflows', label: <>Workflows <span className="segmented-count">{ids(plan.workflows).length}</span></> },
                ]}
              />
            </div>
          )}
          {scope === 'workflows' && (
            <p className="sheet-note">Τα rulesets δεν αλλάζουν. Για να συνδεθούν με νέα statuses, κάνε μετά εισαγωγή με «Rulesets».</p>
          )}
          {tagAlong.length > 0 && (
            <p className="sheet-note sheet-note-warn">
              + {tagAlong.length === 1 ? '1 rule που χρειάζεται' : `${tagAlong.length} rules που χρειάζονται`} τα rulesets και δεν υπάρχει ακόμα στο portal:{' '}
              {tagAlong.map((i) => i.name).join(', ')}
            </p>
          )}
          {tagAlongWorkflows.length > 0 && (
            <p className="sheet-note sheet-note-warn">
              + {tagAlongWorkflows.length === 1 ? '1 workflow' : `${tagAlongWorkflows.length} workflows`} με τα statuses όπου τρέχουν τα rulesets:{' '}
              {tagAlongWorkflows.map((n) => `«${n}»`).join(', ')}
            </p>
          )}
          {available > 1 && (
            <label className="check-row">
              <input type="checkbox" checked={allChosen} disabled={preview.isPending} onChange={(e) => select(scope, e.target.checked)} />
              <span>Επιλογή όλων</span>
            </label>
          )}
          <div className="wf-import-plan" aria-live="polite">
            {shows('workflows') && list(
              'Workflows',
              plan.workflows,
              selectedWorkflows,
              toggleWorkflow,
              (w) => `${w.statusCount} statuses · ${w.transitionCount === 1 ? '1 μετάβαση' : `${w.transitionCount} μεταβάσεις`}`,
              (w) =>
                w.fixed ? (
                  <span className="field-hint mc-detail">Ενημερώνει το «{w.target?.name}»</span>
                ) : (
                  <select
                    className="input mc-target"
                    aria-label={`Πού πάει το ${w.name}`}
                    value={targets.get(w.myclaimId) ?? 'new'}
                    disabled={preview.isPending}
                    onChange={(e) => retarget(w, e.target.value)}
                  >
                    <option value="new">Νέο workflow «{w.name}»</option>
                    {plan.workflowChoices
                      .filter((c) => !c.myclaimId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          Ενημέρωση του «{c.name}»
                        </option>
                      ))}
                  </select>
                ),
            )}
            {shows('rulesets') &&
              list(
                'Rulesets',
                plan.rulesets,
                selectedRulesets,
                toggleRuleset,
                (r) => (r.ruleCount === 1 ? '1 rule' : `${r.ruleCount} rules`),
                (r) =>
                  missingWorkflows(r).length > 0 && (
                    <span className="field-hint mc-detail mc-note">
                      Για να συνδεθεί με statuses χρειάζεται το workflow {missingWorkflows(r).map((id) => `«${workflowName(id)}»`).join(', ')}· επιλέγεται μαζί του.
                    </span>
                  ),
                (r) => missingWorkflows(r).length > 0,
              )}
            {shows('rules') && list('Rules', plan.items, selected, (r) => toggleRule(r.myclaimId), (r) => (r.actionCount === 1 ? '1 ενέργεια' : `${r.actionCount} ενέργειες`))}
            {!available && (
              <p className="sheet-note">{scope === 'all' ? 'Το αρχείο δεν προσθέτει ούτε αλλάζει κάτι.' : 'Σε αυτό το είδος το αρχείο δεν προσθέτει ούτε αλλάζει κάτι.'}</p>
            )}
          </div>
          {count > 0 && (
            <Field label="Αιτιολογία" htmlFor="mc-reason">
              <input id="mc-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </Field>
          )}
        </>
      )}
    </Sheet>
  );
}
