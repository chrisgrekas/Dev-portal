import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { RulesetDetail as RulesetDetailT } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { useCustomerContext } from '../../lib/customer';
import { Button, Empty, ErrorState, Icon, Loading, PageHeader, Section } from '../../components/ui';
import { formatDateTime } from '../../lib/format';
import { useEnvironments, useIdParam, useTitle } from '../../lib/hooks';
import NotFound from '../NotFound';
import { RulesetSheet } from './RulesetSheet';
import { CopySheet } from '../../components/CopySheet';
import { ArchiveSheet, ArchivedBanner } from '../../components/ArchiveSheet';
import { useT } from '../../lib/i18n';

export default function RulesetDetail() {
  const id = useIdParam();
  if (id === null) return <NotFound />;
  return <RulesetPage id={id} />;
}

function RulesetPage({ id }: { id: number }) {
  const tx = useT();
  const { canEdit } = useAuth();
  const ctx = useCustomerContext();
  const envs = useEnvironments();
  const [editing, setEditing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [archive, setArchive] = useState<null | 'archive' | 'restore'>(null);
  const query = useQuery({ queryKey: ['ruleset', id], queryFn: () => api<RulesetDetailT>(`/rulesets/${id}`) });
  useTitle(query.data?.name);

  if (query.isPending) return <Loading />;
  if (query.isError)
    return (
      <>
        <PageHeader title="Ruleset" back={ctx.back} />
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      </>
    );

  const rs = query.data;
  const myclaimStatuses = (rs.extra?.myclaim?.statuses ?? []).map((s) => (typeof s === 'number' ? `#${s}` : (s.name ?? `#${s.id}`)));
  // Ομαδοποίηση βημάτων ανά workflow
  const byWorkflow = new Map<number, { name: string; steps: { id: number; name: string }[] }>();
  for (const s of rs.steps) {
    const g = byWorkflow.get(s.workflow.id) ?? { name: s.workflow.name, steps: [] };
    g.steps.push({ id: s.id, name: s.name });
    byWorkflow.set(s.workflow.id, g);
  }

  return (
    <>
      <PageHeader
        back={ctx.back}
        title={<span className="mono">{rs.name}</span>}
        subtitle={
          rs.applyOnlyOnValidStatus ? (
            <>
              {rs.description}
              {rs.description ? ' ' : ''}
              <span className="badge-guard" title="Apply the set of rules only if the order has a valid status">
                {tx('Μόνο με valid status')}
              </span>
            </>
          ) : (
            rs.description
          )
        }
        actions={
          canEdit && !rs.archivedAt && (
            <>
              <Button variant="danger" onClick={() => setArchive('archive')}>
                Διαγραφή
              </Button>
              <Button variant="secondary" onClick={() => setCopying(true)}>
                Αντιγραφή
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Επεξεργασία
              </Button>
            </>
          )
        }
      />

      {rs.archivedAt && <ArchivedBanner kind="ruleset" archivedAt={rs.archivedAt} onRestore={canEdit ? () => setArchive('restore') : undefined} />}

      <dl className="meta">
        {(
          [
            ['Network', rs.network],
            ['Trigger', rs.triggerType],
            ['Moment', rs.moment],
            ['Valid for', rs.validFor],
            ['Rule set library', rs.library],
            ['Workflows', rs.workflows],
            ['Triggering roles', rs.triggeringRoles],
            ['Clear traffic light', rs.clearTrafficLight ? tx('Ναι') : tx('Όχι')],
            ['Relevant for invoicing', rs.relevantForInvoicing ? tx('Ναι') : tx('Όχι')],
            ['Only on valid status', rs.applyOnlyOnValidStatus ? tx('Ναι') : tx('Όχι')],
            ['Event', rs.trigger],
            [tx('Αυτόματα'), rs.automatic ? tx('Ναι') : tx('Όχι')],
            ['myClaim ID', rs.myclaimId],
            [tx('Περιβάλλον'), envs.data?.find((e) => e.id === rs.environmentId)?.name],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value || '—'}</dd>
          </div>
        ))}
      </dl>

      {rs.customers.length > 0 && (
        <Section title={tx('Πελάτης')}>
          <ul className="list">
            {rs.customers.map((c) => (
              <li key={c.id}>
                <Link to={`/customers/${c.customerNumber}?tab=rulesets`} className="list-row">
                  <div className="list-main">
                    <div className="list-title">{c.name}</div>
                    <div className="list-sub mono">{c.customerNumber}</div>
                  </div>
                  <Icon name="chevron" />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Rules" actions={<span className="section-note">{tx('με σειρά εκτέλεσης')}</span>}>
        {rs.rules.length === 0 ? (
          <Empty title={tx('Κανένα rule')} />
        ) : (
          <ol className="list">
            {rs.rules.map((r, i) => (
              <li key={r.id}>
                <Link to={ctx.link(`/rules/${r.id}`)} className="list-row">
                  <span className="order-no">{i + 1}</span>
                  <div className="list-main">
                    <div className="list-title mono">{r.name}</div>
                    {r.description && <div className="list-sub">{r.description}</div>}
                  </div>
                  <Icon name="chevron" />
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section
        title="Workflow statuses"
        actions={<span className="section-note">{tx('συνδέονται αυτόματα με το workflow')}</span>}
      >
        {myclaimStatuses.length > 0 && (
          <div className="rs-myclaim-statuses">
            <span className="section-note">{tx('Στο myClaim')}</span>
            {myclaimStatuses.map((s) => (
              <span key={s} className="chip">
                {s}
              </span>
            ))}
          </div>
        )}
        {byWorkflow.size === 0 ? (
          <Empty title={tx('Δεν έχει συνδεθεί με status workflow')}>
            {rs.trigger ? tx('Τρέχει σε event — δες «Event».') : undefined}
          </Empty>
        ) : (
          <ul className="list">
            {[...byWorkflow.entries()].map(([wid, g]) => (
              <li key={wid} className="list-row status-row">
                <div className="list-main">
                  <Link to={ctx.link(`/workflows/${wid}`)} className="list-title">
                    {g.name}
                  </Link>
                  <div className="status-chips">
                    {g.steps.map((s) => (
                      // ανοίγει το workflow με το status επιλεγμένο
                      <Link key={s.id} to={ctx.link(`/workflows/${wid}?step=${s.id}`)} className="chip chip-link">
                        {s.name}
                      </Link>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <p className="footnote">{tx('Τελευταία αλλαγή {when}', { when: formatDateTime(rs.updatedAt) })}</p>

      {editing && <RulesetSheet ruleset={rs} onClose={() => setEditing(false)} />}
      {copying && <CopySheet kind="ruleset" source={rs} onClose={() => setCopying(false)} />}
      {archive && (
        <ArchiveSheet
          kind="ruleset"
          item={rs}
          restore={archive === 'restore'}
          warnings={[
            ...(byWorkflow.size ? [`Δεν θα τρέχει στα workflows: ${[...byWorkflow.values()].map((w) => w.name).join(', ')}.`] : []),
            ...(rs.customers.length ? [`Δεν θα φαίνεται στους πελάτες: ${rs.customers.map((c) => c.name).join(', ')}.`] : []),
          ]}
          onClose={() => setArchive(null)}
        />
      )}
    </>
  );
}
