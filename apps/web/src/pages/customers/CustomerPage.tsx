import { Fragment, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { requestStatusMeta } from '../../api/types';
import type { AssociatedCustomer, CustomerHistoryEntry, CustomerOverview, CustomerRef, CustomerRequest, Page } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { CopyIcon, useCopy } from '../../components/Code';
import { CustomerSheet, DeleteCustomerSheet } from '../../components/CustomerSheet';
import { Badge, Button, Empty, ErrorState, Icon, IconButton, Loading, Pagination, Resource, SearchField, Segmented } from '../../components/ui';
import { T, tr, useT } from '../../lib/i18n';
import { CopySheet } from '../../components/CopySheet';
import { ProductsPopover } from '../../components/ProductsPopover';
import { CUSTOMER_TYPE_LABEL, dayKey, formatDateTime, formatDay, formatNumber, formatTime, timeAgo } from '../../lib/format';
import { describeAction, entityLabel, ENTITY_ROUTE, parseStatusAction } from '../../lib/history';
import { CUSTOMER_NUMBER_RE, pushRecent, removeRecent } from '../../lib/customer';
import { useEnvironments, useTitle } from '../../lib/hooks';
import { safeHttpUrl } from '../../lib/url';
import { trReason } from '../../lib/stored';
import { NewRuleSheet } from '../rules/RuleSheets';
import { RulesetSheet } from '../rulesets/RulesetSheet';
import { WorkflowSheet } from '../workflows/WorkflowSheets';
import { WorkflowImportSheet } from '../workflows/WorkflowImportSheet';
import { RequestSheet, RequestStatusControl, RequestWorkflowSheet } from './RequestSheets';
import { MyclaimImportSheet } from './MyclaimImportSheet';
import { CustomerDescription } from './CustomerDescription';

type Tab = 'description' | 'workflows' | 'rules' | 'rulesets' | 'requests' | 'history';
// η Περιγραφη ειναι πρωτη (ειναι η συνοψη), αλλα η προεπιλογη μενει τα Workflows ωστε τα παλια links να μην αλλαζουν
const TABS: Tab[] = ['description', 'workflows', 'rules', 'rulesets', 'requests', 'history'];
const TAB_LABEL: Record<Tab, string> = {
  description: 'Περιγραφή',
  workflows: 'Workflows',
  rules: 'Rules',
  rulesets: 'Rulesets',
  requests: 'Αιτήματα',
  history: 'Ιστορικό',
};
const HISTORY_PAGE = 50;

export default function CustomerPage() {
  const tx = useT();
  const { number = '' } = useParams();
  if (!CUSTOMER_NUMBER_RE.test(number))
    return (
      <div className="hub">
        <Link to="/customers" className="back-link">
          <Icon name="back" size={18} />
          <T>Πελάτες</T>
        </Link>
        <Empty title={tx('Ο αριθμός πελάτη έχει ακριβώς 7 ψηφία')} />
      </div>
    );
  return <Hub number={number} />;
}

const match = (q: string, ...values: (string | null | undefined)[]) =>
  !q || values.some((v) => v?.toLocaleLowerCase('el').includes(q.toLocaleLowerCase('el')));

function NumberBadge({ value }: { value: string }) {
  const tx = useT();
  const [done, copy] = useCopy();
  return (
    <button type="button" className={`number-badge mono${done ? ' done' : ''}`} onClick={() => copy(value)} title={tx('Αντιγραφή αριθμού')}>
      {value}
      <Icon name={done ? 'check' : 'copy'} size={12} />
    </button>
  );
}

/** Συνεργαζόμενοι αριθμοί: κάθε ένας ανοίγει την καρτέλα του πελάτη (ή τη σελίδα «δεν βρέθηκε → δημιουργία»). */
function AssociatedList({ items }: { items: AssociatedCustomer[] }) {
  const tx = useT();
  return (
    <div className="assoc">
      <span className="assoc-label">Associated Customer Numbers</span>
      <ul className="assoc-list">
        {items.map((a) => (
          <li key={a.customerNumber}>
            <Link
              to={`/customers/${a.customerNumber}`}
              className={`assoc-chip${a.name ? '' : ' unknown'}`}
              title={a.name ? `${a.name}${a.type ? ` · ${CUSTOMER_TYPE_LABEL[a.type]}` : ''}` : tx('Δεν υπάρχει ακόμα στο portal')}
            >
              <span className="mono">{a.customerNumber}</span>
              {a.name ? <span className="assoc-name">{a.name}</span> : <span className="assoc-name">{tx('δεν υπάρχει στο portal')}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GitPill({ url }: { url: string }) {
  const display = url.replace(/^https?:\/\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  // Μόνο http(s) γίνεται link (το API ήδη το ελέγχει· εδώ δεύτερη γραμμή άμυνας για παλιά δεδομένα).
  const href = safeHttpUrl(url);
  const content = (
    <>
      <Icon name="git" size={14} />
      <span className="git-pill-text">{display}</span>
      {href && <Icon name="external" size={12} />}
    </>
  );
  return (
    <span className="git-pill">
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" title={url}>
          {content}
        </a>
      ) : (
        <span title={url}>{content}</span>
      )}
      <CopyIcon text={url} label="Αντιγραφή Git URL" />
    </span>
  );
}

function Hub({ number }: { number: string }) {
  const tx = useT();
  const { canEdit, canRequest, isAdmin, user } = useAuth();
  const envs = useEnvironments();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.includes(params.get('tab') as Tab) ? params.get('tab') : 'workflows') as Tab;
  const envParam = Number(params.get('env'));
  const env = Number.isInteger(envParam) && envParam > 0 ? envParam : null;
  const [filter, setFilter] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [sheet, setSheet] = useState<null | 'create' | 'edit' | 'git' | 'delete' | 'import' | 'myclaim'>(null);
  // Αίτημα που επεξεργάζεται / στο οποίο προστίθεται workflow
  // αντιγραφη rule/ruleset κατευθειαν απο τη λιστα
  const [copying, setCopying] = useState<null | { kind: 'rule' | 'ruleset'; source: { id: number; name: string } }>(null);
  const [requestSheet, setRequestSheet] = useState<null | { kind: 'edit' | 'workflow'; request: CustomerRequest }>(null);
  // μη αποθηκευμενες αλλαγες στην περιγραφη: ρωταμε πριν αλλαξει tab (και χαθει ο editor)
  const descDirty = useRef(false);
  const onDescDirty = useCallback((d: boolean) => {
    descDirty.current = d;
  }, []);

  const setParam = (key: string, value: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value === null) n.delete(key);
        else n.set(key, value);
        return n;
      },
      { replace: true },
    );

  const query = useQuery({ queryKey: ['customer', number], queryFn: () => api<CustomerOverview>(`/customers/${number}`) });
  const history = useQuery({
    queryKey: ['customer', number, 'history', { env, page: historyPage }],
    queryFn: () =>
      api<Page<CustomerHistoryEntry>>(`/customers/${number}/history`, {
        query: { environmentId: env, page: historyPage, pageSize: HISTORY_PAGE },
      }),
    enabled: query.isSuccess,
    placeholderData: keepPreviousData,
  });
  const requests = useQuery({
    queryKey: ['customer', number, 'requests'],
    queryFn: () => api<CustomerRequest[]>(`/customers/${number}/requests`),
    enabled: query.isSuccess,
  });
  const c = query.data;
  useTitle(c ? `${c.name} · ${c.customerNumber}` : number);

  useEffect(() => {
    if (c) pushRecent({ customerNumber: c.customerNumber, name: c.name });
  }, [c]);
  // δεν υπάρχει πια (διαγράφηκε ή άλλαξε αριθμό, ίσως από άλλον υπολογιστή): φεύγει από τους «Πρόσφατους»
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 404) removeRecent(number);
  }, [query.error, number]);
  useEffect(() => {
    setFilter('');
  }, [tab, number]);
  useEffect(() => {
    setHistoryPage(1);
  }, [env, number]);

  if (query.isPending) return <Loading />;
  if (query.isError)
    return (
      <div className="hub">
        <Link to="/customers" className="back-link">
          <Icon name="back" size={18} />
          <T>Πελάτες</T>
        </Link>
        <h1 className="hub-title mono">{number}</h1>
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      </div>
    );
  if (!c) return null;

  // ---------- Φίλτρο περιβάλλοντος: εφαρμόζεται σε όλα τα παιδιά ----------
  const workflows = c.workflows.filter((w) => !env || w.environmentId === env);
  const wfIds = new Set(workflows.map((w) => w.id));
  const rules = c.rules.filter((r) => !env || r.environmentIds.includes(env));
  // Τα rulesets χωρίς περιβάλλον φαίνονται σε όλα.
  const rulesets = c.rulesets
    .filter((r) => !env || r.environmentId === null || r.environmentId === env)
    .map((r) => ({ ...r, usedIn: r.usedIn.filter((u) => wfIds.has(u.workflow.id)) }))
    .filter((r) => r.direct || r.usedIn.length > 0);

  const counts: Record<Tab, number | undefined> = {
    description: undefined,
    workflows: workflows.length,
    rules: rules.length,
    rulesets: rulesets.length,
    // Τα αιτήματα δεν έχουν περιβάλλον — ίδια σε κάθε φίλτρο.
    requests: requests.data?.length,
    history: history.data?.total,
  };
  const withC = (path: string) => `${path}?c=${c.customerNumber}`;
  const ref: CustomerRef = { id: c.id, name: c.name, customerNumber: c.customerNumber };
  const envName = (id: number | null) => envs.data?.find((e) => e.id === id)?.name;
  const createFor: Partial<Record<Tab, string>> = {
    workflows: 'Νέο workflow',
    rules: 'Νέο rule',
    rulesets: 'Νέο ruleset',
    requests: 'Νέο αίτημα',
  };

  const list = (items: ReactNode[]) => (items.length ? <ul className="list">{items}</ul> : null);
  const empty = (what: string) => <Empty title={filter ? tx('Κανένα αποτέλεσμα') : env && envName(env) ? tx('{what} στο {env}', { what, env: envName(env)! }) : what} />;

  let body: ReactNode;
  if (tab === 'workflows') {
    body =
      list(
        workflows
          .filter((w) => match(filter, w.name, w.description, w.trigger))
          .map((w) => (
            <li key={w.id}>
              <Link to={withC(`/workflows/${w.id}`)} className="list-row">
                <div className="list-main">
                  <div className="list-title">{w.name}</div>
                  <div className="list-sub">
                    {w.trigger ? (
                      <span className="trigger-inline">{tx('Ενεργοποιείται: {x}', { x: w.trigger })}</span>
                    ) : (
                      <span className="trigger-inline missing">{tx('Δεν έχει οριστεί πότε ενεργοποιείται')}</span>
                    )}
                  </div>
                </div>
                <div className="list-meta">{envName(w.environmentId) && <Badge>{envName(w.environmentId)}</Badge>}</div>
                <Icon name="chevron" />
              </Link>
            </li>
          )),
      ) ?? empty(tx('Κανένα workflow'));
  } else if (tab === 'rules') {
    body =
      list(
        rules
          .filter((r) => match(filter, r.name, r.description, r.myclaimId))
          .map((r) => (
            <li key={r.id} className="list-item-actions">
              <Link to={withC(`/rules/${r.id}`)} className="list-row">
                <div className="list-main">
                  <div className="list-title mono">{r.name}</div>
                  {r.description && <div className="list-sub">{r.description}</div>}
                </div>
                <div className="list-meta">
                  {!env && r.environmentIds.map((id) => envName(id) && <Badge key={id}>{envName(id)}</Badge>)}
                  {r.source === 'sync' && <Badge tone="accent">sync</Badge>}
                  {r.currentVersion != null && <Badge>v{r.currentVersion}</Badge>}
                  <span className="list-time">{timeAgo(r.updatedAt)}</span>
                </div>
                <Icon name="chevron" />
              </Link>
              {canEdit && <IconButton icon="copy" label={`Αντιγραφή ${r.name}`} onClick={() => setCopying({ kind: 'rule', source: r })} />}
            </li>
          )),
      ) ?? empty(tx('Κανένα rule'));
  } else if (tab === 'rulesets') {
    body =
      list(
        rulesets
          .filter((r) => match(filter, r.name, r.description, r.trigger))
          .map((r) => {
            // Ένα badge ανά status (βήμα)· αν το ίδιο status υπάρχει σε πολλά workflows, τα δείχνει στο tooltip.
            const statuses = new Map<string, string[]>();
            r.usedIn.forEach((u) => statuses.set(u.step.name, [...(statuses.get(u.step.name) ?? []), u.workflow.name]));
            return (
              <li key={r.id} className="list-item-actions">
                <Link to={withC(`/rulesets/${r.id}`)} className="list-row">
                  <div className="list-main">
                    <div className="list-title mono">{r.name}</div>
                    {r.description && <div className="list-sub">{r.description}</div>}
                  </div>
                  <div className="list-meta list-meta-wrap">
                    {!env && envName(r.environmentId) && <Badge>{envName(r.environmentId)}</Badge>}
                    {r.trigger && (
                      <span title={tx('Τρέχει: {x}', { x: r.trigger })}>
                        <Badge tone="accent">{r.trigger}</Badge>
                      </span>
                    )}
                    {[...statuses].map(([step, wfs]) => (
                      <span key={step} title={wfs.map((w) => `${w} › ${step}`).join('\n')}>
                        <Badge>{step}</Badge>
                      </span>
                    ))}
                    {!r.trigger && statuses.size === 0 && <Badge tone="orange">{tx('Χωρίς trigger')}</Badge>}
                  </div>
                  <Icon name="chevron" />
                </Link>
                {canEdit && <IconButton icon="copy" label={`Αντιγραφή ${r.name}`} onClick={() => setCopying({ kind: 'ruleset', source: r })} />}
              </li>
            );
          }),
      ) ??
      (filter ? (
        empty('')
      ) : (
        <Empty title={tx('Κανένα ruleset')}>
          {tx('Εμφανίζονται εδώ όσα τρέχουν σε βήμα κάποιου workflow του πελάτη ή έχουν προστεθεί απευθείας στον πελάτη (π.χ. σε εκχώρηση συνεργάτη).')}
        </Empty>
      ));
  } else if (tab === 'requests') {
    body = (
      <Resource query={requests}>
        {(items) => {
          const shown = items.filter((r) => match(filter, r.title, r.body, r.author, r.workflow?.name, requestStatusMeta(r.status).label));
          if (!shown.length)
            return filter ? (
              empty('')
            ) : (
              <Empty title={tx('Κανένα αίτημα')}>{tx('Ό,τι ζητά ο πελάτης, με ποιος το κατέγραψε και πότε — και αν χρειάζεται, ένα workflow γι’ αυτό.')}</Empty>
            );
          return (
            <ul className="request-list">
              {shown.map((r) => (
                <li key={r.id} className="request-card">
                  <div className="request-head">
                    <h3 className="request-title">{r.title}</h3>
                    <div className="request-actions">
                      <RequestStatusControl customerNumber={c.customerNumber} request={r} canEdit={canEdit} />
                      {/* ο sales επεξεργαζεται μονο τα δικα του (το ελεγχει και ο server) */}
                      {(canEdit || (canRequest && r.author === user?.email)) && (
                        <Button variant="plain" size="sm" onClick={() => setRequestSheet({ kind: 'edit', request: r })}>
                          <Icon name="edit" size={14} />
                          Επεξεργασία
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="request-meta" title={formatDateTime(r.createdAt)}>
                    {r.author} · {timeAgo(r.createdAt)}
                    {r.updatedAt !== r.createdAt && <span> · {tx('ενημερώθηκε {when}', { when: timeAgo(r.updatedAt) })}</span>}
                  </p>
                  {r.body.trim() && <p className="request-body">{r.body}</p>}
                  <div className="request-foot">
                    {r.workflow ? (
                      <Link to={withC(`/workflows/${r.workflow.id}`)} className="request-workflow">
                        <Icon name="flow" size={14} />
                        <span>{r.workflow.name}</span>
                        <span className="request-workflow-meta">
                          {tx(r.workflow.stepCount === 1 ? '{n} βήμα' : '{n} βήματα', { n: r.workflow.stepCount })}
                        </span>
                        <Icon name="chevron" size={14} />
                      </Link>
                    ) : (
                      canEdit && (
                        <button type="button" className="link-btn" onClick={() => setRequestSheet({ kind: 'workflow', request: r })}>
                          <Icon name="plus" size={13} />
                          <T>Workflow για το αίτημα</T>
                        </button>
                      )
                    )}
                  </div>
                </li>
              ))}
            </ul>
          );
        }}
      </Resource>
    );
  } else if (tab === 'description') {
    body = <CustomerDescription customer={c} canEdit={canEdit} onDirtyChange={onDescDirty} />;
  } else {
    body = <HistoryList query={history} onPage={setHistoryPage} page={historyPage} withC={withC} envName={env ? undefined : envName} />;
  }

  return (
    <div className="hub">
      <Link to="/customers" className="back-link">
        <Icon name="back" size={18} />
        <T>Πελάτες</T>
      </Link>

      <header className="hub-header">
        <div className="hub-identity">
          <h1 className="hub-title">{c.name}</h1>
          <div className="hub-badges">
            <NumberBadge value={c.customerNumber} />
            {c.type && <Badge tone="accent">{CUSTOMER_TYPE_LABEL[c.type]}</Badge>}
            <ProductsPopover customerNumber={c.customerNumber} assigned={c.products} canEdit={canEdit} />
            {c.gitUrl ? (
              <GitPill url={c.gitUrl} />
            ) : (
              canEdit && (
                <button type="button" className="link-btn add-git" onClick={() => setSheet('git')}>
                  <Icon name="plus" size={13} />
                  <T>Προσθήκη Git URL</T>
                </button>
              )
            )}
          </div>
          {c.associated.length > 0 && <AssociatedList items={c.associated} />}
        </div>
        <div className="hub-controls">
          {envs.data && envs.data.length > 0 && (
            <Segmented
              label="Περιβάλλον"
              value={env ? String(env) : 'all'}
              onChange={(v) => setParam('env', v === 'all' ? null : v)}
              options={[{ value: 'all', label: 'Όλα' }, ...envs.data.map((e) => ({ value: String(e.id), label: e.name }))]}
            />
          )}
          {canEdit && (
            <div className="hub-actions">
              <Button variant="secondary" onClick={() => setSheet('edit')}>
                Επεξεργασία
              </Button>
              {isAdmin && (
                <Button variant="danger" onClick={() => setSheet('delete')}>
                  Διαγραφή
                </Button>
              )}
              {tab === 'workflows' && (
                <Button variant="secondary" onClick={() => setSheet('import')}>
                  Εισαγωγή από md
                </Button>
              )}
              {(tab === 'rules' || tab === 'rulesets') && (
                <Button variant="secondary" onClick={() => setSheet('myclaim')}>
                  Εισαγωγή από myClaim
                </Button>
              )}
              {createFor[tab] && (
                <Button onClick={() => setSheet('create')}>
                  <Icon name="plus" />
                  {createFor[tab]}
                </Button>
              )}
            </div>
          )}
          {/* ο sales δεν επεξεργαζεται τιποτα, μονο καταχωρει αιτηματα */}
          {!canEdit && canRequest && tab === 'requests' && (
            <div className="hub-actions">
              <Button onClick={() => setSheet('create')}>
                <Icon name="plus" />
                {createFor.requests}
              </Button>
            </div>
          )}
        </div>
      </header>

      <div className="hub-tabs">
        <Segmented
          label="Ενότητα"
          value={tab}
          onChange={(t) => {
            if (t !== tab && descDirty.current && !window.confirm(tx('Έχεις μη αποθηκευμένες αλλαγές στην περιγραφή. Να χαθούν;'))) return;
            setParam('tab', t === 'workflows' ? null : t);
          }}
          options={TABS.map((t) => ({
            value: t,
            label: (
              <>
                {TAB_LABEL[t]} {counts[t] !== undefined && <span className="segmented-count">{counts[t]}</span>}
              </>
            ),
          }))}
        />
        {tab !== 'history' && (counts[tab] ?? 0) > 5 && (
          <SearchField value={filter} onChange={setFilter} placeholder={tx('Φιλτράρισμα {what}', { what: tr(TAB_LABEL[tab]).toLowerCase() })} />
        )}
      </div>

      {body}

      {sheet === 'edit' && <CustomerSheet customer={c} onClose={() => setSheet(null)} />}
      {sheet === 'git' && <CustomerSheet customer={c} focusGit onClose={() => setSheet(null)} />}
      {copying && <CopySheet kind={copying.kind} source={copying.source} linkTo={withC} onClose={() => setCopying(null)} />}
      {sheet === 'delete' && <DeleteCustomerSheet customer={c} requestCount={counts.requests} onClose={() => setSheet(null)} />}
      {sheet === 'create' && tab === 'rules' && (
        <NewRuleSheet initialCustomers={[ref]} customerContext={c.customerNumber} onClose={() => setSheet(null)} />
      )}
      {sheet === 'create' && tab === 'workflows' && (
        <WorkflowSheet initialCustomers={[ref]} customerContext={c.customerNumber} onClose={() => setSheet(null)} />
      )}
      {sheet === 'myclaim' && <MyclaimImportSheet customer={ref} onClose={() => setSheet(null)} />}
      {sheet === 'import' && <WorkflowImportSheet customer={ref} onClose={() => setSheet(null)} />}
      {sheet === 'create' && tab === 'rulesets' && (
        <RulesetSheet initialCustomers={[ref]} customerContext={c.customerNumber} onClose={() => setSheet(null)} />
      )}
      {sheet === 'create' && tab === 'requests' && <RequestSheet customer={ref} onClose={() => setSheet(null)} />}
      {requestSheet?.kind === 'edit' && (
        <RequestSheet customer={ref} request={requestSheet.request} onClose={() => setRequestSheet(null)} />
      )}
      {requestSheet?.kind === 'workflow' && (
        <RequestWorkflowSheet customerNumber={c.customerNumber} request={requestSheet.request} onClose={() => setRequestSheet(null)} />
      )}
    </div>
  );
}

function HistoryList({
  query,
  page,
  onPage,
  withC,
  envName,
}: {
  query: UseQueryResult<Page<CustomerHistoryEntry>>;
  page: number;
  onPage: (p: number) => void;
  withC: (path: string) => string;
  /** όνομα περιβάλλοντος σε κάθε εγγραφή· λείπει όταν η λίστα είναι ήδη ενός περιβάλλοντος */
  envName?: (id: number | null) => string | undefined;
}) {
  const tx = useT();
  return (
    <Resource query={query}>
      {(data) => {
        if (data.items.length === 0) return <Empty title={tx('Καμία αλλαγή ακόμα')} />;
        const groups: { key: string; label: string; items: CustomerHistoryEntry[] }[] = [];
        for (const e of data.items) {
          const key = dayKey(e.createdAt);
          const last = groups[groups.length - 1];
          if (last?.key === key) last.items.push(e);
          else groups.push({ key, label: formatDay(e.createdAt), items: [e] });
        }
        return (
          <div className={query.isPlaceholderData ? 'is-stale' : undefined}>
            <p className="section-note section-intro">{tx(data.total === 1 ? '{n} αλλαγή για αυτόν τον πελάτη' : '{n} αλλαγές για αυτόν τον πελάτη', { n: formatNumber(data.total) })}</p>
            {groups.map((g) => (
              <section key={g.key} className="section">
                <h2 className="day-title">{g.label}</h2>
                <ul className="list">
                  {g.items.map((e) => {
                    const route = ENTITY_ROUTE[e.entityType];
                    const name = e.entityName ?? `#${e.entityId}`;
                    const st = parseStatusAction(e.action);
                    return (
                      <li key={e.id} className="log-row">
                        <time className="log-time" dateTime={e.createdAt} title={formatDateTime(e.createdAt)}>
                          {formatTime(e.createdAt)}
                        </time>
                        <div className="list-main">
                          <div className="list-title">
                            {describeAction(e.action)} · <span className="meta-muted">{entityLabel(e.entityType)}</span>{' '}
                            {route && !e.action.startsWith('delete') ? (
                              <Link to={withC(`/${route}/${e.entityId}`)} className="log-entity">
                                {name}
                              </Link>
                            ) : (
                              <span className="log-entity">{name}</span>
                            )}
                            {e.environmentIds.map((id) => envName?.(id) && <Fragment key={id}> <Badge>{envName(id)}</Badge></Fragment>)}
                          </div>
                          {st && (
                            <div className="log-status">
                              <Badge tone={requestStatusMeta(st.from).tone}>{requestStatusMeta(st.from).label}</Badge>
                              <span className="meta-muted" aria-label={tx('σε')}>→</span>
                              <Badge tone={requestStatusMeta(st.to).tone}>{requestStatusMeta(st.to).label}</Badge>
                            </div>
                          )}
                          {e.reason && <div className="list-sub log-reason">{trReason(e.reason)}</div>}
                          <div className="list-sub log-author">{e.author}</div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            <Pagination page={page} pageSize={HISTORY_PAGE} total={data.total} onPage={onPage} />
          </div>
        );
      }}
    </Resource>
  );
}
