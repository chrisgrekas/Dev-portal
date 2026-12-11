import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { RuleAction } from '../../api/types';
import { BRANCH_META, BRANCHES, inBranch, methodTone } from '../../lib/actions';
import { parseCondition, parseParams } from '../../lib/condition';
import { useCustomerContext } from '../../lib/customer';
import { trActionDescription, trCondition, trConditionLine, trContent, trParam } from '../../lib/stored';
import { CodeView, CopyIcon } from '../Code';
import { Badge, Icon, Segmented } from '../ui';
import { tr, useT } from '../../lib/i18n';

/** Λεπτή μπάρα «Trigger / Condition» στην κορυφή του Action Stack· οι συνθήκες από myClaim ένας όρος ανά γραμμή. */
export function ConditionBar({ condition }: { condition: string }) {
  const lines = parseCondition(condition)?.map(trConditionLine);
  return (
    <div className={`condition-bar${lines ? ' condition-bar-rich' : ''}`}>
      <span className="condition-label">Trigger / Condition</span>
      {lines ? (
        <div className="condition-lines">
          {lines.map((l, i) => (
            <div key={i} className="condition-line" style={{ paddingLeft: l.depth * 20 }}>
              {l.join && <span className="condition-join">{l.join}</span>}
              {l.kind === 'term' ? (
                <>
                  <span className="condition-field">{l.field}</span>
                  <span className="condition-op">{l.op}</span>
                  {l.value && <span className="condition-value">{l.value}</span>}
                </>
              ) : (
                <span className={/^[()]$/.test(l.text) ? 'condition-paren' : 'condition-note'}>{l.text}</span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <code className="condition-text">{condition}</code>
      )}
      <CopyIcon text={trCondition(condition).replace(/\t/g, ' ')} label="Αντιγραφή συνθήκης" />
    </div>
  );
}

type HttpTab = 'headers' | 'request' | 'response';
const HTTP_TABS: { key: HttpTab; label: string }[] = [
  { key: 'headers', label: 'Headers' },
  { key: 'request', label: 'Request' },
  { key: 'response', label: 'Response' },
];

function HttpBody({ action }: { action: RuleAction }) {
  const tx = useT();
  // Μόνο τα tabs που έχουν περιεχόμενο· προεπιλογή το Request αν υπάρχει.
  const available = HTTP_TABS.filter((t) => action[t.key]?.trim());
  const [tab, setTab] = useState<HttpTab>(available.find((t) => t.key === 'request')?.key ?? available[0]?.key ?? 'request');
  if (!available.length) return <p className="action-muted">{tx('Χωρίς headers / request / response.')}</p>;
  const current = available.some((t) => t.key === tab) ? tab : available[0].key;
  return (
    <div className="action-http-body">
      <Segmented label="Περιεχόμενο κλήσης" value={current} onChange={setTab} options={available.map((t) => ({ value: t.key, label: t.label }))} />
      <CodeView code={action[current] ?? ''} label={HTTP_TABS.find((t) => t.key === current)?.label} />
    </div>
  );
}

function ActionCard({ action, index }: { action: RuleAction; index: number }) {
  const tx = useT();
  const ctx = useCustomerContext();
  const head = (action.typeName || action.title) && (
    <div className="action-head">
      {action.typeName && <Badge tone="neutral">{action.typeName}</Badge>}
      {action.title && <span className="action-title">{action.title}</span>}
    </div>
  );

  let body = null;
  switch (action.layout) {
    case 'http':
      body = (
        <>
          <div className="action-http-line">
            {action.method && <Badge tone={methodTone(action.method)}>{action.method}</Badge>}
            {action.url ? (
              <>
                <code className="action-url" title={action.url}>
                  {action.url}
                </code>
                <CopyIcon text={action.url} label="Αντιγραφή URL" />
              </>
            ) : (
              <span className="action-muted">{tx('Χωρίς URL')}</span>
            )}
          </div>
          <HttpBody action={action} />
        </>
      );
      break;
    case 'code':
    case 'text': {
      const params = action.layout === 'text' && action.content ? parseParams(action.content) : null;
      body = params ? (
        <dl className="action-params">
          {params.map(trParam).map((p, i) => (
            <div key={i}>
              <dt>{p.name}</dt>
              <dd>{p.value}</dd>
            </div>
          ))}
        </dl>
      ) : action.content?.trim() ? (
        <CodeView
          code={action.layout === 'text' ? trContent(action.content) : action.content}
          label={action.layout === 'code' ? tx('Κώδικας') : (action.typeName ?? tx('Κείμενο'))}
        />
      ) : action.description ? null : (
        <p className="action-muted">{tx('Κενό.')}</p>
      );
      break;
    }
    case 'rule_ref':
      body = action.targetRuleId ? (
        <Link to={ctx.link(`/rules/${action.targetRuleId}`)} className="action-rule-link">
          <Icon name="arrow" size={14} />
          <span>
            Apply Rule: <span className="mono">{action.targetRuleName ?? `#${action.targetRuleId}`}</span>
          </span>
          <Icon name="chevron" size={14} />
        </Link>
      ) : (
        <p className="action-muted">{tx('Δεν έχει επιλεγεί rule.')}</p>
      );
      break;
    case 'status':
      body = (
        <div className="action-status-line">
          <span className="status-pill">{action.statusName || '—'}</span>
          {action.conditionNote && <span className="action-muted">{action.conditionNote}</span>}
        </div>
      );
      break;
  }

  return (
    <li className={`action-card action-${action.layout}`}>
      <span className="action-index" aria-label={tx('Ενέργεια {n}', { n: index + 1 })}>
        {index + 1}
      </span>
      <div className="action-main">
        {head}
        {action.description && <p className="action-description">{trActionDescription(action.description)}</p>}
        {body}
      </div>
    </li>
  );
}

/**
 * Το περιεχόμενο μιας έκδοσης: Action Stack αν έχει ενέργειες, αλλιώς ο κώδικας όπως πριν.
 * Αν μια έκδοση έχει και ενέργειες και ελεύθερο κώδικα, ο κώδικας εμφανίζεται από κάτω.
 */
export function VersionContent({
  version,
}: {
  version: { version: number; code: string; triggerCondition: string | null; actions: RuleAction[] | null };
}) {
  const tx = useT();
  const actions = version.actions ?? [];
  if (actions.length)
    return (
      <>
        <ActionStack actions={actions} triggerCondition={version.triggerCondition} />
        {version.code && (
          <div className="action-extra-code">
            <CodeView code={version.code} label={`${tx('Κώδικας')} · v${version.version}`} />
          </div>
        )}
      </>
    );
  return (
    <div className="action-stack">
      {version.triggerCondition && <ConditionBar condition={version.triggerCondition} />}
      {version.code ? (
        <CodeView code={version.code} label={`v${version.version}`} />
      ) : (
        <div className="state">
          <p className="state-title">{tx('Χωρίς περιεχόμενο ακόμα')}</p>
          <p className="state-text">{tx('Placeholder rule — πρόσθεσε ενέργειες ή κώδικα με «Νέα έκδοση».')}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Οι ενέργειες μιας έκδοσης ανά κλάδο: PASS (όταν καλύπτονται τα κριτήρια) και, μόνο αν υπάρχουν, FAIL.
 * Η αρίθμηση ξεκινά από το 1 σε κάθε κλάδο.
 */
export function ActionStack({ actions, triggerCondition }: { actions: RuleAction[]; triggerCondition?: string | null }) {
  const tx = useT();
  const hasFail = inBranch(actions, 'fail').length > 0;
  return (
    <div className="action-stack">
      {triggerCondition && <ConditionBar condition={triggerCondition} />}
      {BRANCHES.filter((b) => b === 'pass' || hasFail).map((b) => {
        const list = inBranch(actions, b);
        const meta = BRANCH_META[b];
        return (
          <section key={b} className={`branch-section branch-${b}`} aria-label={`${meta.tag}: ${tr(meta.title)}`}>
            <h3 className="branch-title">
              <Badge tone={meta.tone}>{meta.tag}</Badge>
              {tr(meta.title)}
            </h3>
            {list.length ? (
              <ol className="action-list">
                {list.map((a, i) => (
                  <ActionCard key={a.id} action={a} index={i} />
                ))}
              </ol>
            ) : (
              <p className="branch-none">{tx('Καμία ενέργεια σε αυτή την περίπτωση.')}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
