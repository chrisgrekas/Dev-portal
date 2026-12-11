import { useEffect, useRef, useState, type Ref } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { WorkflowDetail as WorkflowDetailT, WorkflowGraph } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { useCustomerContext } from '../../lib/customer';
import { Chip } from '../../components/Pickers';
import { Badge, Button, Empty, ErrorState, Icon, IconButton, Loading, PageHeader, Resource, Section, Segmented } from '../../components/ui';
import { T, useT } from '../../lib/i18n';
import { WorkflowDiagram, type DiagramHandle, type StepPosition } from '../../components/WorkflowDiagram';
import { downloadBlob } from '../../lib/download';
import { trWorkflowRole } from '../../lib/stored';
import { useIdParam, useTitle } from '../../lib/hooks';
import NotFound from '../NotFound';
import { DeleteStepSheet, DeleteWorkflowSheet, StepSheet, TransitionRolesSheet, TransitionSheet, WorkflowSheet } from './WorkflowSheets';
import { WorkflowImportSheet } from './WorkflowImportSheet';
import { RulesetSheet } from '../rulesets/RulesetSheet';

type GraphNode = WorkflowGraph['nodes'][number];
type View = 'diagram' | 'list';

export default function WorkflowDetail() {
  const id = useIdParam();
  if (id === null) return <NotFound />;
  return <WorkflowPage id={id} />;
}

function WorkflowPage({ id }: { id: number }) {
  const tx = useT();
  const { canEdit } = useAuth();
  const ctx = useCustomerContext();
  const [params, setParams] = useSearchParams();
  const view: View = params.get('view') === 'list' ? 'list' : 'diagram';
  const [sheet, setSheet] = useState<null | 'edit' | 'step' | 'transition' | 'import' | 'delete'>(null);
  const wfQuery = useQuery({ queryKey: ['workflow', id], queryFn: () => api<WorkflowDetailT>(`/workflows/${id}`) });
  const graphQuery = useQuery({ queryKey: ['workflow', id, 'graph'], queryFn: () => api<WorkflowGraph>(`/workflows/${id}/graph`) });
  useTitle(wfQuery.data?.name);
  const exportMd = useMutation({
    mutationFn: () => api<{ markdown: string }>(`/workflows/${id}/markdown`),
    onSuccess: (r) => downloadBlob(wfQuery.data?.name ?? 'workflow', 'md', new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' })),
  });
  const diagram = useRef<DiagramHandle>(null);
  const exportPng = useMutation({
    mutationFn: async () => {
      if (!diagram.current) throw new Error('Το διάγραμμα δεν είναι έτοιμο.');
      return diagram.current.toPng();
    },
    onSuccess: (png) => downloadBlob(wfQuery.data?.name ?? 'workflow', 'png', png),
  });

  if (wfQuery.isPending) return <Loading />;
  if (wfQuery.isError)
    return (
      <>
        <PageHeader title="Workflow" back={ctx.back} />
        <ErrorState error={wfQuery.error} onRetry={() => wfQuery.refetch()} />
      </>
    );

  const wf = wfQuery.data;
  // Workflow αιτήματος πελάτη: πίσω στα Αιτήματα του πελάτη (δεν υπάρχει στα Workflows).
  const requestLink = wf.request ? `/customers/${wf.request.customer.customerNumber}?tab=requests` : null;
  const back = wf.request ? { to: requestLink!, label: tx('{name} · Αιτήματα', { name: wf.request.customer.name }) } : ctx.back;

  return (
    <>
      <PageHeader
        back={back}
        title={wf.name}
        subtitle={wf.description}
        actions={
          <>
            <Button variant="secondary" onClick={() => exportMd.mutate()} busy={exportMd.isPending}>
              Εξαγωγή md
            </Button>
            {/* η εικόνα βγαίνει από το διάγραμμα της οθόνης, οπότε όχι στην προβολή «Λίστα» */}
            {view === 'diagram' && !!graphQuery.data?.nodes.length && (
              <Button variant="secondary" onClick={() => exportPng.mutate()} busy={exportPng.isPending}>
                Εξαγωγή PNG
              </Button>
            )}
            {canEdit && (
              <>
                <Button variant="secondary" onClick={() => setSheet('import')}>
                  Εισαγωγή από md
                </Button>
                <Button variant="secondary" onClick={() => setSheet('edit')}>
                  Επεξεργασία
                </Button>
                {/* το workflow αιτήματος σβήνεται μόνο μαζί με το αίτημα */}
                {!wf.request && (
                  <Button variant="danger" onClick={() => setSheet('delete')}>
                    Διαγραφή
                  </Button>
                )}
              </>
            )}
          </>
        }
      />

      {exportPng.isError && <ErrorState error={exportPng.error} onRetry={() => exportPng.mutate()} />}
      {exportMd.isError && <ErrorState error={exportMd.error} onRetry={() => exportMd.mutate()} />}

      <div className={`trigger-card${wf.trigger ? '' : ' missing'}`}>
        <span className="trigger-label">{tx('Πότε ενεργοποιείται')}</span>
        <p className="trigger-text">
          {wf.trigger ?? (canEdit ? tx('Δεν έχει οριστεί — πάτα «Επεξεργασία» για να το συμπληρώσεις.') : tx('Δεν έχει οριστεί.'))}
        </p>
      </div>

      <dl className="meta">
        <div>
          <dt>{tx('Περιβάλλον')}</dt>
          <dd>{wf.environment ? <Chip>{wf.environment.name}</Chip> : '—'}</dd>
        </div>
        {wf.request ? (
          <div>
            <dt>{tx('Αίτημα πελάτη')}</dt>
            <dd>
              <Link to={requestLink!}>{wf.request.title}</Link>
              <span className="meta-muted"> · {wf.request.customer.name}</span>
            </dd>
          </div>
        ) : (
          <div>
            <dt>{tx('Πελάτες')}</dt>
            <dd>{wf.customers.length ? wf.customers.map((c) => <Chip key={c.id}>{c.name}</Chip>) : '—'}</dd>
          </div>
        )}
        <div>
          <dt>{tx('Βήματα')}</dt>
          <dd>{wf.steps.length}</dd>
        </div>
      </dl>

      <Section
        title={tx('Ροή')}
        actions={
          <div className="section-actions">
            {canEdit && (
              <>
                <Button variant="plain" size="sm" onClick={() => setSheet('transition')} disabled={wf.steps.length === 0}>
                  <Icon name="arrow" size={14} />
                  Μετάβαση
                </Button>
                <Button variant="plain" size="sm" onClick={() => setSheet('step')}>
                  <Icon name="plus" size={14} />
                  Βήμα
                </Button>
              </>
            )}
            <Segmented
              label="Προβολή"
              value={view}
              onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v === 'diagram') n.delete('view'); else n.set('view', v); return n; }, { replace: true })}
              options={[
                { value: 'diagram', label: 'Διάγραμμα' },
                { value: 'list', label: 'Λίστα' },
              ]}
            />
          </div>
        }
      >
        <Resource query={graphQuery}>
          {(g) =>
            g.nodes.length === 0 ? (
              <Empty title={tx('Δεν υπάρχουν βήματα ακόμα')} />
            ) : view === 'diagram' ? (
              <DiagramView graph={g} handle={diagram} />
            ) : (
              <Flow graph={g} />
            )
          }
        </Resource>
      </Section>

      {sheet === 'edit' && <WorkflowSheet workflow={wf} onClose={() => setSheet(null)} />}
      {sheet === 'import' && <WorkflowImportSheet workflow={wf} onClose={() => setSheet(null)} />}
      {sheet === 'delete' && (
        <DeleteWorkflowSheet workflow={wf} transitions={graphQuery.data?.edges.length ?? 0} backTo={back.to} onClose={() => setSheet(null)} />
      )}
      {sheet === 'step' && <StepSheet workflowId={wf.id} steps={wf.steps} onClose={() => setSheet(null)} />}
      {sheet === 'transition' && <TransitionSheet workflowId={wf.id} steps={wf.steps} onClose={() => setSheet(null)} />}
    </>
  );
}

// ---------- Διάγραμμα + λεπτομέρειες επιλεγμένου βήματος ----------
function DiagramView({ graph, handle }: { graph: WorkflowGraph; handle: Ref<DiagramHandle> }) {
  const tx = useT();
  const { canEdit } = useAuth();
  const ctx = useCustomerContext();
  const qc = useQueryClient();
  // ?step=… (π.χ. από τη σελίδα ruleset) → ανοίγει με αυτό το status επιλεγμένο
  const [params] = useSearchParams();
  const [selectedId, setSelectedId] = useState<number | null>(() => Number(params.get('step')) || null);
  const selected = graph.nodes.find((n) => n.id === selectedId) ?? null;
  const key = ['workflow', graph.workflow.id, 'graph'];
  // δεξί κλικ σε βήμα -> μενού· από εκεί επεξεργασία / διαγραφή
  const [menu, setMenu] = useState<null | { id: number; x: number; y: number }>(null);
  const [action, setAction] = useState<null | { kind: 'edit' | 'delete'; id: number }>(null);
  const actionNode = action ? graph.nodes.find((n) => n.id === action.id) ?? null : null;

  // θέσεις βημάτων: μόνο εμφάνιση (χωρίς αιτιολογία / ιστορικό)
  const layout = useMutation({
    mutationFn: (positions: StepPosition[] | null) =>
      positions
        ? api<WorkflowGraph>(`/workflows/${graph.workflow.id}/layout`, { method: 'PUT', body: { positions } })
        : api<WorkflowGraph>(`/workflows/${graph.workflow.id}/layout`, { method: 'DELETE' }),
    onSuccess: (g) => qc.setQueryData(key, g),
    onError: () => qc.invalidateQueries({ queryKey: key }), // πίσω στις θέσεις του server
  });

  // νέα μετάβαση από τις τελείες του διαγράμματος (χωρίς ετικέτα)
  const connect = useMutation({
    mutationFn: (body: { fromStepId: number; toStepId: number }) =>
      api(`/workflows/${graph.workflow.id}/transitions`, { method: 'POST', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workflow', graph.workflow.id] });
      qc.invalidateQueries({ queryKey: ['changelog'] });
    },
  });

  return (
    <>
      <WorkflowDiagram
        handle={handle}
        graph={graph}
        selectedId={selected?.id ?? null}
        onSelect={setSelectedId}
        onMove={canEdit ? (p) => layout.mutate(p) : undefined}
        onResetLayout={canEdit ? () => layout.mutate(null) : undefined}
        onNodeMenu={canEdit ? (id, at) => setMenu({ id, ...at }) : undefined}
        onConnect={canEdit ? (fromStepId, toStepId) => connect.mutate({ fromStepId, toStepId }) : undefined}
        rulesetHref={(id) => ctx.link(`/rulesets/${id}`)}
      />
      {menu && (
        <StepMenu
          at={menu}
          onClose={() => setMenu(null)}
          items={[
            { label: tx('Rules του βήματος'), onClick: () => setSelectedId(menu.id) },
            { label: tx('Επεξεργασία'), icon: 'edit', onClick: () => setAction({ kind: 'edit', id: menu.id }) },
            { label: tx('Διαγραφή'), icon: 'trash', danger: true, onClick: () => setAction({ kind: 'delete', id: menu.id }) },
          ]}
        />
      )}
      {action?.kind === 'edit' && actionNode && (
        <StepSheet workflowId={graph.workflow.id} steps={graph.nodes} step={actionNode} onClose={() => setAction(null)} />
      )}
      {action?.kind === 'delete' && actionNode && (
        <DeleteStepSheet
          workflowId={graph.workflow.id}
          step={{ id: actionNode.id, name: actionNode.name, rulesetCount: actionNode.rulesets.length }}
          transitions={graph.edges.filter((e) => e.source === actionNode.id || e.target === actionNode.id).length}
          onClose={() => setAction(null)}
          onDeleted={() => setSelectedId((s) => (s === actionNode.id ? null : s))}
        />
      )}
      <div className="wf-legend">
        <span>
          <i className="wf-key wf-key-terminal" /> {tx('Αρχή / τέλος')}
        </span>
        <span>
          <i className="wf-key wf-key-process" /> {tx('Βήμα')}
        </span>
        <span>
          <i className="wf-key wf-key-decision" /> {tx('Απόφαση')}
        </span>
        <span>
          <i className="wf-key wf-key-back" /> {tx('Επιστροφή')}
        </span>
        <span className="wf-legend-hint">
          {layout.isError
            ? tx('Η νέα θέση δεν αποθηκεύτηκε')
            : connect.isError
              ? tx('Η μετάβαση δεν δημιουργήθηκε')
              : canEdit
              ? tx('Κλικ: rules · σύρε το βήμα για μετακίνηση · σύρε από μια τελεία σε άλλο βήμα για μετάβαση · δεξί κλικ: επεξεργασία / διαγραφή')
              : tx('Πάτα ένα βήμα για να δεις τα rules του')}
        </span>
      </div>
      {selected && <StepPanel node={selected} graph={graph} onClose={() => setSelectedId(null)} />}
    </>
  );
}

type Edge = WorkflowGraph['edges'][number];

/** Επόμενες καταστάσεις με τους ρόλους τους. Με onEdit, κλικ σε μία → αλλαγή ρόλων. */
function Transitions({ node, graph, onEdit }: { node: GraphNode; graph: WorkflowGraph; onEdit?: (e: Edge) => void }) {
  const tx = useT();
  const names = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const position = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const here = position.get(node.id) ?? 0;
  const out = graph.edges.filter((e) => e.source === node.id);
  if (!out.length) return null;
  return (
    <div className="flow-transitions">
      {out.map((e) => {
        const back = (position.get(e.target) ?? 0) <= here;
        const className = `flow-transition${back ? ' back' : ''}`;
        const content = (
          <>
            <Icon name={back ? 'loop' : 'arrow'} size={13} />
            {names.get(e.target) ?? `#${e.target}`}
            {e.label && <span className="flow-transition-label">{e.label}</span>}
            {e.roles.length > 0 && <span className="flow-transition-roles">{e.roles.map(trWorkflowRole).join(', ')}</span>}
          </>
        );
        return onEdit ? (
          <button key={e.id} type="button" className={className} title={tx('Αλλαγή ρόλων')} onClick={() => onEdit(e)}>
            {content}
          </button>
        ) : (
          <span key={e.id} className={className}>
            {content}
          </span>
        );
      })}
    </div>
  );
}

function StepRulesets({ node }: { node: GraphNode }) {
  const tx = useT();
  const ctx = useCustomerContext();
  if (node.rulesets.length === 0) return <p className="meta-muted flow-empty">{tx('Κανένα ruleset σε αυτό το βήμα')}</p>;
  return (
    <div className="flow-rulesets">
      {node.rulesets.map((rs) => (
        <div key={rs.id} className="flow-ruleset">
          <Link to={ctx.link(`/rulesets/${rs.id}`)} className="flow-ruleset-name mono">
            {rs.name}
          </Link>
          {rs.applyOnlyOnValidStatus && (
            <span className="badge-guard" title="Apply the set of rules only if the order has a valid status">
              valid status
            </span>
          )}
          {rs.rules.length > 0 ? (
            <ol className="flow-rules">
              {rs.rules.map((r) => (
                <li key={r.id}>
                  <Link to={ctx.link(`/rules/${r.id}`)} className="mono" title={r.description ?? undefined}>
                    {r.name}
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <span className="meta-muted">{tx('χωρίς rules')}</span>
          )}
        </div>
      ))}
    </div>
  );
}

function StepNotes({ node }: { node: GraphNode }) {
  if (!node.description) return null;
  return <p className="step-notes">{node.description}</p>;
}

function StepPanel({ node, graph, onClose }: { node: GraphNode; graph: WorkflowGraph; onClose: () => void }) {
  const { canEdit } = useAuth();
  const ctx = useCustomerContext();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [edge, setEdge] = useState<Edge | null>(null);
  return (
    <div className="flow-card wf-panel" key={node.id}>
      <div className="flow-card-head">
        <h3>{node.name}</h3>
        <div className="wf-panel-actions">
          <Transitions node={node} graph={graph} onEdit={canEdit ? setEdge : undefined} />
          <IconButton icon="close" label="Κλείσιμο" onClick={onClose} />
        </div>
      </div>
      <StepNotes node={node} />
      <StepRulesets node={node} />
      {canEdit && (
        <div className="wf-panel-footer">
          <Button variant="plain" size="sm" onClick={() => setEditing(true)}>
            <Icon name="edit" size={14} />
            Επεξεργασία βήματος
          </Button>
          <Button variant="plain" size="sm" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />
            Νέο ruleset σε αυτό το βήμα
          </Button>
        </div>
      )}
      {edge && (
        <TransitionRolesSheet
          workflowId={graph.workflow.id}
          transition={{ id: edge.id, from: node.name, to: graph.nodes.find((n) => n.id === edge.target)?.name ?? '', roles: edge.roles }}
          onClose={() => setEdge(null)}
        />
      )}
      {editing && <StepSheet workflowId={graph.workflow.id} steps={graph.nodes} step={node} onClose={() => setEditing(false)} />}
      {creating && (
        <RulesetSheet
          initialSteps={[{ id: node.id, name: node.name, workflow: graph.workflow }]}
          customerContext={ctx.customer ?? undefined}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}

// ---------- Λίστα (κάθετη ροή) ----------
function Flow({ graph }: { graph: WorkflowGraph }) {
  const tx = useT();
  // ?step=… → τονίζεται και φέρνεται στην οθόνη
  const [params] = useSearchParams();
  const focus = Number(params.get('step')) || null;
  useEffect(() => {
    if (focus) document.getElementById(`step-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus]);
  return (
    <ol className="flow">
      {graph.nodes.map((node, i) => (
        <li key={node.id} id={`step-${node.id}`} className={`flow-step${node.id === focus ? ' flow-step-focus' : ''}`}>
          <div className="flow-marker" aria-hidden="true">
            <span className="flow-dot">{i + 1}</span>
            {i < graph.nodes.length - 1 && <span className="flow-line" />}
          </div>
          <div className="flow-card">
            <div className="flow-card-head">
              <h3>{node.name}</h3>
              <Transitions node={node} graph={graph} />
            </div>
            <StepNotes node={node} />
            <StepRulesets node={node} />
          </div>
        </li>
      ))}
      {graph.edges.length === 0 && graph.nodes.length > 1 && (
        <li className="flow-note">
          <Badge tone="orange">{tx('Δεν έχουν οριστεί μεταβάσεις')}</Badge>
        </li>
      )}
    </ol>
  );
}

// ---------- Μενού δεξιού κλικ σε βήμα ----------
type MenuItem = { label: string; icon?: 'edit' | 'trash'; danger?: boolean; onClick: () => void };

function StepMenu({ at, items, onClose }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);

  useEffect(() => {
    // μέσα στην οθόνη, ακόμα κι αν το δεξί κλικ έγινε κοντά στην άκρη
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ x: Math.min(at.x, window.innerWidth - r.width - 8), y: Math.min(at.y, window.innerHeight - r.height - 8) });
      el.querySelector<HTMLButtonElement>('button')?.focus();
    }
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [at, onClose]);

  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          role="menuitem"
          className={`context-menu-item${it.danger ? ' danger' : ''}`}
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          {it.icon ? <Icon name={it.icon} size={14} /> : <span className="context-menu-gap" />}
          <T>{it.label}</T>
        </button>
      ))}
    </div>
  );
}
