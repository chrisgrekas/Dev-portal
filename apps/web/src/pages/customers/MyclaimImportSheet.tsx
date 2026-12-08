import { useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import type { CustomerRef, MyclaimImportItem, MyclaimImportPlan, MyclaimImportRuleset } from '../../api/types';
import { Sheet } from '../../components/Sheet';
import { Badge, Button, Field } from '../../components/ui';
import { formatDateTime } from '../../lib/format';
import { myclaimBookmarklet } from '../../lib/myclaimExport';

const MAX_BYTES = 5 * 1024 * 1024; // ίδιο με το όριο του API
const canImport = (i: MyclaimImportItem) => i.status === 'new' || i.status === 'changed';

const GROUPS: [string, MyclaimImportItem['status']][] = [
  ['νέα', 'new'],
  ['με αλλαγές', 'changed'],
  ['δεν μπορούν να περάσουν', 'error'],
  ['χωρίς αλλαγές', 'same'],
];
const ids = (items: MyclaimImportItem[]) => items.filter(canImport).map((i) => i.myclaimId);

/** Rules και rulesets του πελάτη από το αρχείο του σελιδοδείκτη: αρχείο → προεπισκόπηση (δεν γράφει τίποτα) → επιλογή → εισαγωγή. */
export function MyclaimImportSheet({ customer, onClose }: { customer: CustomerRef; onClose: () => void }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<MyclaimImportPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedRulesets, setSelectedRulesets] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('Εισαγωγή από myClaim');
  const [fileError, setFileError] = useState<string | null>(null);

  const form = (f: File, fields: Record<string, string> = {}) => {
    const body = new FormData();
    for (const [k, v] of Object.entries({ customerNumber: customer.customerNumber, ...fields })) body.append(k, v);
    body.append('file', f);
    return body;
  };
  const preview = useMutation({
    mutationFn: (f: File) => api<MyclaimImportPlan>('/rules/myclaim-import/preview', { method: 'POST', body: form(f) }),
    onSuccess: (p) => {
      setPlan(p);
      setSelected(new Set(ids(p.items)));
      setSelectedRulesets(new Set(ids(p.rulesets)));
    },
  });
  const apply = useMutation({
    mutationFn: () =>
      api<{ created: number; updated: number }>('/rules/myclaim-import', {
        method: 'POST',
        body: form(file!, { token: plan!.token, selected: [...selected].join(','), selectedRulesets: [...selectedRulesets].join(','), reason: reason.trim() }),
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
    preview.reset();
    apply.reset();
    if (f.size > MAX_BYTES) return setFileError('Το αρχείο ξεπερνά τα 5MB.');
    setFile(f);
    preview.mutate(f);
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
  const toggleRuleset = (r: MyclaimImportRuleset) => {
    const next = new Set(selectedRulesets);
    if (!next.delete(r.myclaimId)) {
      next.add(r.myclaimId);
      setSelected(new Set([...selected, ...r.needs]));
    }
    setSelectedRulesets(next);
  };

  const available = plan ? ids(plan.items).length + ids(plan.rulesets).length : 0;
  const count = selected.size + selectedRulesets.size;
  const list = <T extends MyclaimImportItem>(kind: string, items: T[], chosen: Set<string>, toggle: (i: T) => void, size: (i: T) => string) =>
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
                {canImport(i) && <input type="checkbox" checked={chosen.has(i.myclaimId)} onChange={() => toggle(i)} />}
                <span>
                  {i.name || i.myclaimId} {!i.active && <Badge>ανενεργό</Badge>}
                  <span className="field-hint mc-detail">{[`myClaim ${i.myclaimId}`, size(i), ...i.changes].join(' · ')}</span>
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
      onSubmit={() => (plan ? apply.mutate() : file && preview.mutate(file))}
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
          <li>Στο myClaim, με τον λογαριασμό του σωστού πελάτη, άνοιξε τη λίστα Rules και πάτησε τον σελιδοδείκτη.</li>
          <li>
            Δώσε τον αριθμό <span className="mono">{customer.customerNumber}</span> και διάλεξε εδώ το αρχείο που θα κατέβει.
          </li>
        </ol>
      )}
      {!plan && (
        <p className="sheet-note">
          Το αρχείο περιέχει τα rules όπως είναι στο myClaim, μαζί με τυχόν κωδικούς και κλειδιά. Σβήσ' το από τις Λήψεις μετά την εισαγωγή.
        </p>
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
          {available > 1 && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={count === available}
                onChange={(e) => {
                  setSelected(new Set(e.target.checked ? ids(plan.items) : []));
                  setSelectedRulesets(new Set(e.target.checked ? ids(plan.rulesets) : []));
                }}
              />
              <span>Επιλογή όλων</span>
            </label>
          )}
          <div className="wf-import-plan" aria-live="polite">
            {list('Rulesets', plan.rulesets, selectedRulesets, toggleRuleset, (r) => (r.ruleCount === 1 ? '1 rule' : `${r.ruleCount} rules`))}
            {list('Rules', plan.items, selected, (r) => toggleRule(r.myclaimId), (r) => (r.actionCount === 1 ? '1 ενέργεια' : `${r.actionCount} ενέργειες`))}
            {!available && <p className="sheet-note">Το αρχείο δεν προσθέτει ούτε αλλάζει κάτι.</p>}
          </div>
          {available > 0 && (
            <Field label="Αιτιολογία" htmlFor="mc-reason">
              <input id="mc-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </Field>
          )}
        </>
      )}
    </Sheet>
  );
}
