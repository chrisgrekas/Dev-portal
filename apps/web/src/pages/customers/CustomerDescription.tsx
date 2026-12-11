import { ChangeEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../api/client';
import type { CustomerDescription as Description, CustomerOverview } from '../../api/types';
import { Markdown } from '../../components/Markdown';
import { Button, Empty, Icon, Segmented } from '../../components/ui';
import { formatDateTime, timeAgo } from '../../lib/format';
import { useT } from '../../lib/i18n';

const MAX_CHARS = 100_000; // ίδιο με MAX.description στο API
const MAX_FILE = 5 * 1024 * 1024;
const ACCEPT = '.md,.markdown,.docx';
const REPLACE_CONFIRM = 'Ο editor έχει ήδη κείμενο. Να αντικατασταθεί από το αρχείο;';
const DISCARD_CONFIRM = 'Έχεις μη αποθηκευμένες αλλαγές στην περιγραφή. Να χαθούν;';

/** Η βάση πάνω στην οποία ξεκίνησε η επεξεργασία: με αυτήν ο server καταλαβαίνει αν άλλαξε κάτι στο μεταξύ (409). */
type Base = { text: string; updatedAt: string | null };

/**
 * Tab «Περιγραφή»: markdown για το τι θέλει ο πελάτης. Όλοι διαβάζουν· editors/admins γράφουν ή εισάγουν
 * .md / .docx (μετατρέπεται στον server και μπαίνει στον editor για έλεγχο — δεν σώζεται μόνο του).
 * Αποθήκευση μόνο με «Αποθήκευση» (ή Ctrl/⌘+S).
 */
export function CustomerDescription({
  customer,
  canEdit,
  onDirtyChange,
}: {
  customer: Pick<CustomerOverview, 'customerNumber'> & Description;
  canEdit: boolean;
  /** για να ρωτήσει η σελίδα πριν αλλάξει tab όσο υπάρχουν μη αποθηκευμένες αλλαγές */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const tx = useT();
  const qc = useQueryClient();
  const key = ['customer', customer.customerNumber];
  const [base, setBase] = useState<Base | null>(null); // null = ανάγνωση
  const [draft, setDraft] = useState('');
  const [view, setView] = useState<'write' | 'preview'>('write');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const editing = base !== null;
  const dirty = editing && draft !== base.text;

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  // κλεισιμο/ανανεωση του browser tab με αλλαγες -> ο browser ρωταει
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const startEdit = (text = customer.description ?? '') => {
    setBase({ text: customer.description ?? '', updatedAt: customer.descriptionUpdatedAt });
    setDraft(text);
    setView('write');
    setError(null);
    setConflict(false);
  };
  const stopEdit = () => {
    setBase(null);
    setWarnings([]);
    setError(null);
    setConflict(false);
  };
  const cancel = () => {
    if (dirty && !window.confirm(DISCARD_CONFIRM)) return;
    stopEdit();
  };

  // ---------- αποθήκευση ----------
  const save = useMutation({
    mutationFn: (updatedAt: string | null) =>
      api<Description>(`/customers/${customer.customerNumber}/description`, {
        method: 'PUT',
        body: { description: draft, baseUpdatedAt: updatedAt },
      }),
    onMutate: () => setError(null),
    onSuccess: (saved) => {
      qc.setQueryData<CustomerOverview>(key, (old) => (old ? { ...old, ...saved } : old));
      // και το ιστορικο του πελατη (ειναι κατω απο το ιδιο key)
      qc.invalidateQueries({ queryKey: key });
      stopEdit();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        qc.invalidateQueries({ queryKey: key, exact: true });
      } else setError(errorMessage(e));
    },
  });
  const canSave = editing && dirty && draft.length <= MAX_CHARS && !save.isPending;
  const submit = () => canSave && save.mutate(base.updatedAt);

  // ---------- εισαγωγή αρχείου ----------
  const convert = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api<{ markdown: string; warnings: string[] }>('/markdown/convert', { method: 'POST', body: form });
    },
    onMutate: () => setError(null),
    onSuccess: (res) => {
      if (editing) setDraft(res.markdown);
      else startEdit(res.markdown);
      setWarnings(res.warnings);
      setView('preview'); // να δει αμεσως πως βγηκε η μετατροπη
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const pickFile = () => {
    // ρωταμε πριν ανοιξει ο διαλογος, ωστε το «Ακυρο» να μην αφηνει τιποτα μισο
    const current = editing ? draft : (customer.description ?? '');
    if (current.trim() && !window.confirm(REPLACE_CONFIRM)) return;
    fileRef.current?.click();
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // για να ξαναδιαλεξεις το ιδιο αρχειο
    if (!file) return;
    // ιδιοι ελεγχοι με τον server, απλως για αμεση απαντηση
    if (/\.doc$/i.test(file.name)) return setError('Τα παλιά αρχεία .doc δεν υποστηρίζονται — αποθήκευσέ το ως .docx.');
    if (!/\.(md|markdown|docx)$/i.test(file.name)) return setError('Υποστηρίζονται μόνο αρχεία .md και .docx.');
    if (file.size > MAX_FILE) return setError('Το αρχείο ξεπερνά τα 5MB.');
    convert.mutate(file);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      submit();
    }
  };

  const fileInput = <input ref={fileRef} type="file" accept={ACCEPT} hidden onChange={onFile} />;
  const importButton = (label: string) => (
    <Button variant="secondary" size="sm" onClick={pickFile} busy={convert.isPending}>
      <Icon name="arrow" size={14} />
      {label}
    </Button>
  );
  const errorBox = error && (
    <div className="desc-alert error" role="alert">
      {error}
    </div>
  );
  const meta = customer.descriptionUpdatedAt && (
    <span className="desc-meta" title={formatDateTime(customer.descriptionUpdatedAt)}>
      {customer.descriptionUpdatedBy
        ? tx('Τελευταία αλλαγή από {who} {when}', { who: customer.descriptionUpdatedBy, when: timeAgo(customer.descriptionUpdatedAt) })
        : tx('Τελευταία αλλαγή {when}', { when: timeAgo(customer.descriptionUpdatedAt) })}
    </span>
  );

  // ---------- ανάγνωση ----------
  if (!editing) {
    if (!customer.description) {
      return (
        <div className="desc">
          {fileInput}
          <Empty title={tx('Δεν υπάρχει ακόμα περιγραφή για αυτόν τον πελάτη.')}>
            {canEdit && (
              <div className="desc-empty-actions">
                <Button size="sm" onClick={() => startEdit()}>
                  <Icon name="plus" size={14} />
                  Προσθήκη περιγραφής
                </Button>
                {importButton('Εισαγωγή (.md / .docx)')}
              </div>
            )}
          </Empty>
          {errorBox}
        </div>
      );
    }
    return (
      <div className="desc">
        {fileInput}
        <div className="desc-bar">
          {meta}
          {canEdit && (
            <Button variant="secondary" size="sm" onClick={() => startEdit()}>
              <Icon name="edit" size={14} />
              Επεξεργασία
            </Button>
          )}
        </div>
        {errorBox}
        <article className="desc-article">
          <Markdown source={customer.description} />
        </article>
      </div>
    );
  }

  // ---------- επεξεργασία ----------
  const near = draft.length > MAX_CHARS * 0.9;
  return (
    <div className="desc desc-editing" onKeyDown={onKeyDown}>
      {fileInput}
      <div className="desc-bar">
        <div className="desc-bar-left">
          <Segmented
            label="Προβολή"
            value={view}
            onChange={setView}
            options={[
              { value: 'write', label: 'Γραφή' },
              { value: 'preview', label: 'Προεπισκόπηση' },
            ]}
          />
          {importButton('Εισαγωγή αρχείου (.md, .docx)')}
        </div>
        <div className="desc-bar-right">
          {near && (
            <span className={`desc-count${draft.length > MAX_CHARS ? ' over' : ''}`}>
              {draft.length.toLocaleString('el-GR')} / {MAX_CHARS.toLocaleString('el-GR')}
            </span>
          )}
          <Button variant="secondary" size="sm" onClick={cancel} disabled={save.isPending}>
            Ακύρωση
          </Button>
          <Button size="sm" onClick={submit} disabled={!canSave} busy={save.isPending}>
            Αποθήκευση
          </Button>
        </div>
      </div>

      {conflict && (
        <div className="desc-alert warn" role="alert">
          <span>
            Η περιγραφή άλλαξε{customer.descriptionUpdatedBy ? ` από ${customer.descriptionUpdatedBy}` : ''}
            {customer.descriptionUpdatedAt ? ` ${timeAgo(customer.descriptionUpdatedAt)}` : ''} όσο την επεξεργαζόσουν. Το κείμενό σου
            δεν χάθηκε.
          </span>
          <span className="desc-alert-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (!window.confirm('Να χαθούν οι αλλαγές σου και να φορτωθεί η νέα έκδοση;')) return;
                startEdit();
              }}
            >
              Φόρτωση της νέας
            </Button>
            <Button
              variant="danger"
              size="sm"
              busy={save.isPending}
              onClick={() => {
                setConflict(false);
                // νεα βαση = η τωρινη εκδοση του server: σκοπιμη αντικατασταση
                setBase((b) => b && { ...b, updatedAt: customer.descriptionUpdatedAt });
                save.mutate(customer.descriptionUpdatedAt);
              }}
            >
              Αντικατάσταση με το δικό μου
            </Button>
          </span>
        </div>
      )}
      {errorBox}
      {warnings.length > 0 && (
        <div className="desc-alert info">
          {warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      )}

      <div className={`desc-editor view-${view}`}>
        <textarea
          className="input mono markdown-input desc-input"
          aria-label="Περιγραφή (markdown)"
          placeholder={'# Τι θέλει ο πελάτης\n\n- Απαιτήσεις\n- Επιχειρησιακό πλαίσιο\n- Σημειώσεις'}
          spellCheck={false}
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="markdown-preview desc-preview">{draft.trim() ? <Markdown source={draft} /> : <Empty title={tx('Κενή περιγραφή')} />}</div>
      </div>
      <p className="desc-hint">Markdown: ## τίτλοι, **έντονα**, λίστες, πίνακες, ```κώδικας```. Ctrl/⌘+S για αποθήκευση.</p>
    </div>
  );
}
