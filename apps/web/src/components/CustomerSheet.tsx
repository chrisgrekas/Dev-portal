import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Customer, CustomerType } from '../api/types';
import { CUSTOMER_TYPE_LABEL, CUSTOMER_TYPES } from '../lib/format';
import { CUSTOMER_NUMBER_RE, pushRecent, removeRecent } from '../lib/customer';
import { Sheet } from './Sheet';
import { Field } from './ui';

const URL_RE = /^https?:\/\/\S+$/i;

/** Ήπιος μετρητής ψηφίων: γκρι όσο γράφεις, πράσινος στο 7 / 7 — χωρίς κόκκινα σφάλματα. */
export function DigitCounter({ value }: { value: string }) {
  return <span className={`digit-counter${value.length === 7 ? ' ok' : ''}`}>{value.length} / 7</span>;
}

/** Δημιουργία πελάτη (χωρίς `customer`) ή επεξεργασία (όνομα, αριθμός, Git URL). */
export function CustomerSheet({
  customer,
  initialNumber = '',
  focusGit,
  onClose,
}: {
  customer?: Pick<Customer, 'customerNumber' | 'name' | 'type' | 'gitUrl'> & { associated?: { customerNumber: string }[] };
  initialNumber?: string;
  focusGit?: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const isNew = !customer;
  const [customerNumber, setNumber] = useState(customer?.customerNumber ?? initialNumber);
  const [name, setName] = useState(customer?.name ?? '');
  // νεος πελατης: κανενας ρολος επιλεγμενος, για να τον διαλεξει ο χρηστης συνειδητα
  const [type, setType] = useState<CustomerType | ''>(customer?.type ?? '');
  const [gitUrl, setGitUrl] = useState(customer?.gitUrl ?? '');
  const [reason, setReason] = useState('');
  const [assocText, setAssocText] = useState((customer?.associated ?? []).map((a) => a.customerNumber).join(', '));
  const git = gitUrl.trim();
  const gitOk = !git || URL_RE.test(git);
  // «1234567, 7654321» → ['1234567', '7654321'] (κόμμα, κενό ή αλλαγή γραμμής)
  const assocNumbers = [...new Set(assocText.split(/[\s,;]+/).filter(Boolean))];
  const assocBad = assocNumbers.filter((n) => !CUSTOMER_NUMBER_RE.test(n));
  const assocSelf = assocNumbers.includes(customerNumber);

  const m = useMutation({
    mutationFn: () =>
      isNew
        ? api<Customer>('/customers', {
            method: 'POST',
            body: { customerNumber, name: name.trim(), type, gitUrl: git || undefined, associatedNumbers: assocNumbers },
          })
        : api<Customer>(`/customers/${customer.customerNumber}`, {
            method: 'PATCH',
            body: {
              name: name.trim(),
              type,
              ...(customerNumber !== customer.customerNumber ? { customerNumber } : {}),
              gitUrl: git,
              associatedNumbers: assocNumbers,
              reason: reason.trim(),
            },
          }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['customers'] });
      // άλλαξε ο αριθμός: η κάρτα με τον παλιό δεν οδηγεί πια πουθενά
      if (!isNew && c.customerNumber !== customer.customerNumber) removeRecent(customer.customerNumber);
      pushRecent({ customerNumber: c.customerNumber, name: c.name });
      if (isNew || c.customerNumber !== customer.customerNumber) navigate(`/customers/${c.customerNumber}`, { replace: !isNew });
      onClose();
    },
  });

  return (
    <Sheet
      title={isNew ? 'Νέος πελάτης' : 'Επεξεργασία πελάτη'}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel={isNew ? 'Δημιουργία' : 'Αποθήκευση'}
      submitDisabled={!CUSTOMER_NUMBER_RE.test(customerNumber) || !name.trim() || !type || !gitOk || assocBad.length > 0 || assocSelf || (!isNew && !reason.trim())}
      busy={m.isPending}
      error={m.error}
    >
      <div className="form-grid form-grid-number">
        <Field label="Αριθμός πελάτη" htmlFor="cu-num" hint={<DigitCounter value={customerNumber} />}>
          <input
            id="cu-num"
            className="input mono"
            inputMode="numeric"
            autoComplete="off"
            maxLength={7}
            placeholder="1234567"
            value={customerNumber}
            onChange={(e) => setNumber(e.target.value.replace(/\D/g, '').slice(0, 7))}
            data-autofocus={isNew && !initialNumber}
            required
          />
        </Field>
        <Field label="Όνομα" htmlFor="cu-name">
          <input
            id="cu-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-autofocus={(isNew && !!initialNumber) || (!isNew && !focusGit)}
            required
          />
        </Field>
      </div>
      <Field label="Ρόλος" htmlFor="cu-type">
        <select id="cu-type" className="select" value={type} onChange={(e) => setType(e.target.value as CustomerType)} required>
          {!type && (
            <option value="" disabled>
              Διάλεξε ρόλο…
            </option>
          )}
          {CUSTOMER_TYPES.map((t) => (
            <option key={t} value={t}>
              {CUSTOMER_TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Git repository"
        htmlFor="cu-git"
        hint={gitOk ? 'Προαιρετικό — π.χ. https://gitlab.example.com/dat/pelatis' : 'Το URL ξεκινά με https:// ή http://'}
      >
        <input
          id="cu-git"
          className="input mono"
          type="url"
          inputMode="url"
          placeholder="https://"
          value={gitUrl}
          onChange={(e) => setGitUrl(e.target.value)}
          data-autofocus={!!focusGit}
        />
      </Field>
      <Field
        label="Associated Customer Numbers"
        htmlFor="cu-assoc"
        hint={
          assocBad.length
            ? `Δεν είναι 7ψήφιοι αριθμοί: ${assocBad.join(', ')}`
            : assocSelf
              ? 'Ο πελάτης δεν μπορεί να είναι συνεργαζόμενος με τον εαυτό του.'
              : 'Προαιρετικό — συνεργαζόμενοι αριθμοί πελάτη, χωρισμένοι με κόμμα. Φαίνονται και στη σελίδα του άλλου πελάτη.'
        }
      >
        <input
          id="cu-assoc"
          className="input mono"
          inputMode="numeric"
          autoComplete="off"
          placeholder="π.χ. 1234567, 7654321"
          value={assocText}
          onChange={(e) => setAssocText(e.target.value)}
        />
      </Field>
      {!isNew && (
        <Field label="Γιατί γίνεται η αλλαγή;" htmlFor="cu-reason">
          <input id="cu-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
        </Field>
      )}
    </Sheet>
  );
}

/** Διαγραφή πελάτη (μόνο admin). Για επιβεβαίωση ζητάει να γραφτεί ο αριθμός του πελάτη. */
export function DeleteCustomerSheet({
  customer,
  requestCount,
  onClose,
}: {
  customer: Pick<Customer, 'customerNumber' | 'name'>;
  requestCount?: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => api(`/customers/${customer.customerNumber}`, { method: 'DELETE', body: { reason: reason.trim() } }),
    onSuccess: () => {
      removeRecent(customer.customerNumber);
      qc.removeQueries({ queryKey: ['customer', customer.customerNumber] });
      qc.invalidateQueries({ queryKey: ['customers'] });
      navigate('/', { replace: true });
      onClose();
    },
  });
  return (
    <Sheet
      title={`Διαγραφή «${customer.name}»;`}
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Διαγραφή"
      submitVariant="danger"
      submitDisabled={confirm !== customer.customerNumber || !reason.trim()}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note sheet-note-warn">
        Σβήνονται μαζί {requestCount ? `και τα ${requestCount} αιτήματα` : 'και τα αιτήματα'} του πελάτη, με τα workflows τους. Δεν αναιρείται.
      </p>
      <p className="sheet-note">
        Τα κοινά workflows, rules, rulesets και snippets δεν σβήνονται, απλώς αποσυνδέονται από τον πελάτη. Το ιστορικό αλλαγών παραμένει.
      </p>
      <Field label={`Γράψε ${customer.customerNumber} για επιβεβαίωση`} htmlFor="cu-del-num">
        <input
          id="cu-del-num"
          className="input mono"
          inputMode="numeric"
          autoComplete="off"
          maxLength={7}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value.replace(/\D/g, '').slice(0, 7))}
          data-autofocus
          required
        />
      </Field>
      <Field label="Γιατί διαγράφεται;" htmlFor="cu-del-reason">
        <input id="cu-del-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Field>
    </Sheet>
  );
}
