import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { REQUEST_STATUSES, requestStatusMeta } from '../../api/types';
import type { CustomerRef, CustomerRequest, RequestStatus } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Sheet } from '../../components/Sheet';
import { Badge, Button, Field, Segmented } from '../../components/ui';
import { useT } from '../../lib/i18n';

function useInvalidateRequests(customerNumber: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['customer', customerNumber] }); // λίστα αιτημάτων + ιστορικό
    qc.invalidateQueries({ queryKey: ['changelog'] });
  };
}

/** Νέο αίτημα / επεξεργασία. Ο συντάκτης μπαίνει αυτόματα από τον server (ο συνδεδεμένος χρήστης). */
export function RequestSheet({ customer, request, onClose }: { customer: CustomerRef; request?: CustomerRequest; onClose: () => void }) {
  const { user, canEdit } = useAuth();
  const navigate = useNavigate();
  const invalidate = useInvalidateRequests(customer.customerNumber);
  const isNew = !request;
  const [title, setTitle] = useState(request?.title ?? '');
  const [body, setBody] = useState(request?.body ?? '');
  const [status, setStatus] = useState<RequestStatus>(request?.status ?? 'todo');
  const [withWorkflow, setWithWorkflow] = useState(false);
  const [workflowName, setWorkflowName] = useState('');
  const [reason, setReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api<CustomerRequest>(`/customers/${customer.customerNumber}/requests`, {
            method: 'POST',
            body: {
              title: title.trim(),
              body,
              status,
              // Κενό όνομα → παίρνει τον τίτλο του αιτήματος
              workflowName: withWorkflow ? workflowName.trim() || title.trim() : undefined,
            },
          })
        : api<CustomerRequest>(`/customer-requests/${request.id}`, {
            method: 'PATCH',
            // ο sales δεν αλλαζει status, οποτε δεν το στελνουμε καθολου
            body: { title: title.trim(), body, ...(canEdit ? { status } : {}), reason: reason.trim() },
          }),
    onSuccess: (r) => {
      invalidate();
      // Μόλις φτιάχτηκε workflow → κατευθείαν στο διάγραμμα για να μπουν βήματα.
      if (isNew && r.workflow) navigate(`/workflows/${r.workflow.id}?c=${customer.customerNumber}`);
      else onClose();
    },
  });

  const remove = useMutation({
    mutationFn: () => api(`/customer-requests/${request!.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });

  return (
    <Sheet
      title={isNew ? 'Νέο αίτημα πελάτη' : 'Επεξεργασία αιτήματος'}
      size="lg"
      onClose={onClose}
      onSubmit={() => save.mutate()}
      submitLabel={isNew ? 'Καταχώρηση' : 'Αποθήκευση'}
      submitDisabled={!title.trim() || (!isNew && !reason.trim())}
      busy={save.isPending || remove.isPending}
      error={save.error ?? remove.error}
      footer={
        // διαγραφη μονο για admin/editor
        !isNew && canEdit && (
          <Button
            variant="plain"
            className="btn-destructive sheet-footer-start"
            onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
          >
            {confirmDelete ? (request.workflow ? 'Σίγουρα; Σβήνεται και το workflow' : 'Σίγουρα; Διαγραφή') : 'Διαγραφή'}
          </Button>
        )
      }
    >
      <p className="sheet-note">
        {isNew ? (
          <>
            Πελάτης <strong>{customer.name}</strong> · καταχωρεί <strong>{user?.email}</strong>
          </>
        ) : (
          <>
            Το έγραψε <strong>{request.author}</strong>
          </>
        )}
      </p>
      <Field label="Τίτλος" htmlFor="req-title">
        <input
          id="req-title"
          className="input"
          placeholder="π.χ. Να μπει το πεδίο VIN στο deeplink"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
          required
        />
      </Field>
      {/* ο sales καταχωρει παντα σε To-do, χωρις workflow */}
      {canEdit && (
        <Field label="Κατάσταση">
          <Segmented label="Κατάσταση αιτήματος" value={status} options={REQUEST_STATUSES} onChange={setStatus} />
        </Field>
      )}
      <Field label="Τι ζήτησε ο πελάτης" htmlFor="req-body">
        <textarea id="req-body" className="input" rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </Field>

      {isNew && canEdit && (
        <div className="request-workflow-option">
          <label className="check-row">
            <input type="checkbox" checked={withWorkflow} onChange={(e) => setWithWorkflow(e.target.checked)} />
            <span>
              Δημιουργία workflow για αυτό το αίτημα
              <span className="field-hint"> — μένει μέσα στο αίτημα, δεν μπαίνει στα Workflows του πελάτη</span>
            </span>
          </label>
          {withWorkflow && (
            <Field label="Όνομα workflow" htmlFor="req-wf-name" hint="Κενό → ίδιο με τον τίτλο του αιτήματος.">
              <input
                id="req-wf-name"
                className="input"
                placeholder={title.trim() || 'Όνομα workflow'}
                value={workflowName}
                onChange={(e) => setWorkflowName(e.target.value)}
              />
            </Field>
          )}
        </div>
      )}

      {!isNew && (
        <Field label="Γιατί γίνεται η αλλαγή;" htmlFor="req-reason">
          <input id="req-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} required />
        </Field>
      )}
    </Sheet>
  );
}

/** Workflow για αίτημα που δεν έχει ακόμα. */
export function RequestWorkflowSheet({ customerNumber, request, onClose }: { customerNumber: string; request: CustomerRequest; onClose: () => void }) {
  const navigate = useNavigate();
  const invalidate = useInvalidateRequests(customerNumber);
  const [name, setName] = useState(request.title);
  const m = useMutation({
    mutationFn: () => api<CustomerRequest>(`/customer-requests/${request.id}/workflow`, { method: 'POST', body: { name: name.trim() } }),
    onSuccess: (r) => {
      invalidate();
      navigate(`/workflows/${r.workflow!.id}?c=${customerNumber}`);
    },
  });
  return (
    <Sheet
      title="Workflow για το αίτημα"
      onClose={onClose}
      onSubmit={() => m.mutate()}
      submitLabel="Δημιουργία"
      submitDisabled={!name.trim()}
      busy={m.isPending}
      error={m.error}
    >
      <p className="sheet-note">
        Για το αίτημα «{request.title}». Το workflow μένει μέσα στο αίτημα και δεν εμφανίζεται στα Workflows του πελάτη.
      </p>
      <Field label="Όνομα workflow" htmlFor="rwf-name">
        <input id="rwf-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
      </Field>
    </Sheet>
  );
}

/** Status στην κάρτα: badge για viewers, γρήγορη αλλαγή για editors (χωρίς αιτιολογία — τη γράφει ο server). */
export function RequestStatusControl({ customerNumber, request, canEdit }: { customerNumber: string; request: CustomerRequest; canEdit: boolean }) {
  const tx = useT();
  const invalidate = useInvalidateRequests(customerNumber);
  const m = useMutation({
    mutationFn: (status: RequestStatus) => api(`/customer-requests/${request.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: invalidate,
  });
  const meta = requestStatusMeta(m.isPending && m.variables ? m.variables : request.status);
  if (!canEdit) return <Badge tone={meta.tone}>{meta.label}</Badge>;
  return (
    <select
      className={`badge badge-${meta.tone} status-select`}
      aria-label={tx('Κατάσταση: {x}', { x: meta.label })}
      title={m.error ? tx('Η αλλαγή δεν αποθηκεύτηκε') : tx('Αλλαγή κατάστασης')}
      value={meta.value}
      disabled={m.isPending}
      onChange={(e) => m.mutate(e.target.value as RequestStatus)}
    >
      {REQUEST_STATUSES.map((s) => (
        <option key={s.value} value={s.value}>
          {s.label}
        </option>
      ))}
    </select>
  );
}
