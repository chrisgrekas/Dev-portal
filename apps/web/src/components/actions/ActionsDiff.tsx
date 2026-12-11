import type { RuleAction } from '../../api/types';
import { ACTION_FIELDS, BRANCH_META, BRANCHES, branchOf, inBranch } from '../../lib/actions';
import { trActionDescription, trCondition, trContent } from '../../lib/stored';
import { DiffView } from '../Code';
import { Badge, Empty } from '../ui';
import { msg, tr, useT } from '../../lib/i18n';

const label = (a: RuleAction) => [a.typeName, a.title].filter(Boolean).join(' — ') || msg('Περιγραφή');

/** Τιμή πεδίου όπως τη δείχνει η καρτέλα της ενέργειας. */
const shown = (a: RuleAction, key: keyof RuleAction) => {
  const v = String(a[key] ?? '');
  if (key === 'description') return trActionDescription(v);
  return key === 'content' && a.layout === 'text' ? trContent(v) : v;
};

/** Αναγνώσιμο κείμενο μιας ενέργειας — για όσες προστέθηκαν/αφαιρέθηκαν ολόκληρες. */
function serialize(a: RuleAction) {
  const lines = [label(a)];
  if (a.description) lines.push(`── ${msg('Περιγραφή')} ──`, shown(a, 'description'));
  for (const f of ACTION_FIELDS[a.layout]) {
    const v = a[f.key];
    if (v === undefined || v === null || v === '') continue;
    if (f.long) lines.push(`── ${tr(f.label)} ──`, shown(a, f.key));
    else lines.push(`${tr(f.label)}: ${v}`);
  }
  return lines.join('\n');
}

type Change =
  | { kind: 'added'; index: number; action: RuleAction }
  | { kind: 'removed'; index: number; action: RuleAction }
  | { kind: 'changed'; index: number; before: RuleAction; after: RuleAction };

/** Τι άλλαξε στην ίδια ενέργεια: πεδία κειμένου με DiffView, μικρά πεδία ως «παλιό → νέο». */
function ChangedFields({ before, after, index }: { before: RuleAction; after: RuleAction; index: number }) {
  const fields = [
    { key: 'typeName' as const, label: 'Τύπος' },
    { key: 'title' as const, label: 'Τίτλος' },
    { key: 'description' as const, label: 'Περιγραφή', long: true },
    ...ACTION_FIELDS[after.layout],
  ];
  return (
    <div className="action-diff-fields">
      {fields.map((f) => {
        const a = shown(before, f.key);
        const b = shown(after, f.key);
        if (a === b) return null;
        if ('long' in f && f.long) return <DiffView key={f.key} oldText={a} newText={b} label={`#${index + 1} · ${tr(f.label)}`} />;
        return (
          <div key={f.key} className="action-diff-inline">
            <span className="action-diff-field">{tr(f.label)}</span>
            <span className="diff-old">{a || '—'}</span>
            <span className="action-diff-arrow">→</span>
            <span className="diff-new">{b || '—'}</span>
          </div>
        );
      })}
    </div>
  );
}

export function ConditionDiff({ before, after }: { before?: string | null; after?: string | null }) {
  const a = trCondition(before?.trim() || '');
  const b = trCondition(after?.trim() || '');
  if (a === b) return null;
  return (
    <div className="action-diff-inline condition-diff">
      <span className="action-diff-field">Trigger / Condition</span>
      <span className="diff-old">{a || '—'}</span>
      <span className="action-diff-arrow">→</span>
      <span className="diff-new">{b || '—'}</span>
    </div>
  );
}

type VersionLike = { code: string; triggerCondition?: string | null; actions?: RuleAction[] | null };

/**
 * Πλήρες diff δύο εκδόσεων: συνθήκη, ενέργειες (ανά ενέργεια) και ελεύθερος κώδικας.
 * Για παλιά rules χωρίς ενέργειες είναι απλώς το DiffView του κώδικα, όπως πριν.
 */
export function VersionDiff({ before, after, label: codeLabel }: { before: VersionLike; after: VersionLike; label?: string }) {
  const tx = useT();
  const withActions = Boolean(before.actions?.length || after.actions?.length);
  const withCode = Boolean(before.code || after.code) || !withActions;
  return (
    <div className="version-diff">
      <ConditionDiff before={before.triggerCondition} after={after.triggerCondition} />
      {withActions && <BranchedActionsDiff before={before.actions ?? []} after={after.actions ?? []} />}
      {withCode && <DiffView oldText={before.code} newText={after.code} label={withActions ? `${tx('Κώδικας')} · ${codeLabel ?? ''}` : codeLabel} />}
    </div>
  );
}

/** Τι άλλαξε ανάμεσα σε δύο λίστες ενεργειών. Όσες είναι στο skip (π.χ. μετακινήθηκαν σε άλλο κλάδο) αγνοούνται. */
function computeDiff(before: RuleAction[], after: RuleAction[], skip: Set<string> = new Set()) {
  const oldById = new Map(before.map((a, i) => [a.id, { a, i }]));
  const newIds = new Set(after.map((a) => a.id));
  const changes: Change[] = [];

  // οι δεικτες ειναι οι πραγματικες θεσεις στη λιστα (και με τις skip), για σωστη αριθμηση
  after.forEach((a, i) => {
    if (skip.has(a.id)) return;
    const prev = oldById.get(a.id);
    if (!prev) changes.push({ kind: 'added', index: i, action: a });
    else if (serialize(prev.a) !== serialize(a)) {
      changes.push({ kind: 'changed', index: i, before: prev.a, after: a });
    }
  });
  before.forEach((a, i) => {
    if (!skip.has(a.id) && !newIds.has(a.id)) changes.push({ kind: 'removed', index: i, action: a });
  });

  // Άλλαξε μόνο η σειρά των κοινών ενεργειών;
  const common = after.filter((a) => oldById.has(a.id) && !skip.has(a.id)).map((a) => a.id);
  const commonBefore = before.filter((a) => newIds.has(a.id) && !skip.has(a.id)).map((a) => a.id);
  const reordered = common.join('|') !== commonBefore.join('|');
  return { changes, reordered };
}

/**
 * Diff ενεργειών χωρισμένο σε PASS / FAIL. Για rules χωρίς FAIL (σε καμία από τις δύο εκδόσεις) είναι
 * ακριβώς το παλιό diff, χωρίς επικεφαλίδες. Ενέργεια που άλλαξε κλάδο φαίνεται μία φορά ως «μετακινήθηκε».
 */
function BranchedActionsDiff({ before, after }: { before: RuleAction[]; after: RuleAction[] }) {
  const tx = useT();
  if (![...before, ...after].some((a) => branchOf(a) === 'fail')) return <ActionsDiff before={before} after={after} />;

  const prev = new Map(before.map((a) => [a.id, a]));
  const moved = after.filter((a) => prev.has(a.id) && branchOf(prev.get(a.id)!) !== branchOf(a));
  const skip = new Set(moved.map((a) => a.id));
  const sections = BRANCHES.map((b) => ({ b, before: inBranch(before, b), after: inBranch(after, b) }))
    .filter((x) => {
      const d = computeDiff(x.before, x.after, skip);
      return d.changes.length > 0 || d.reordered;
    });

  if (!moved.length && !sections.length) return <Empty title={tx('Καμία αλλαγή στις ενέργειες')} />;
  return (
    <div className="branch-diffs">
      {moved.map((a) => {
        const from = prev.get(a.id)!;
        const index = inBranch(after, branchOf(a)).findIndex((x) => x.id === a.id);
        return (
          <section key={`m-${a.id}`} className="action-diff-block">
            <h4 className="action-diff-title">
              <span className="action-index">{index + 1}</span> {label(a)}{' '}
              <span className="action-diff-tag changed">
                {tx('μετακινήθηκε {from} → {to}', { from: BRANCH_META[branchOf(from)].tag, to: BRANCH_META[branchOf(a)].tag })}
              </span>
            </h4>
            {serialize(from) !== serialize(a) && <ChangedFields before={from} after={a} index={index} />}
          </section>
        );
      })}
      {sections.map(({ b, before: bb, after: aa }) => (
        <section key={b} className={`branch-diff branch-${b}`}>
          <h4 className="branch-title">
            <Badge tone={BRANCH_META[b].tone}>{BRANCH_META[b].tag}</Badge>
            {tr(BRANCH_META[b].title)}
          </h4>
          <ActionsDiff before={bb} after={aa} skip={skip} />
        </section>
      ))}
    </div>
  );
}

/** Diff ανά ενέργεια (ταίριασμα με το σταθερό id): μόνο όσες προστέθηκαν, αφαιρέθηκαν ή άλλαξαν. */
export function ActionsDiff({ before, after, skip }: { before: RuleAction[]; after: RuleAction[]; skip?: Set<string> }) {
  const tx = useT();
  const { changes, reordered } = computeDiff(before, after, skip);

  const counts = {
    added: changes.filter((c) => c.kind === 'added').length,
    removed: changes.filter((c) => c.kind === 'removed').length,
    changed: changes.filter((c) => c.kind === 'changed').length,
  };

  if (!changes.length && !reordered) return <Empty title={tx('Καμία αλλαγή στις ενέργειες')} />;

  return (
    <div className="actions-diff">
      <div className="actions-diff-summary">
        {counts.added > 0 && <Badge tone="green">{tx('+{n} νέες', { n: counts.added })}</Badge>}
        {counts.removed > 0 && <Badge tone="orange">{tx('−{n} αφαιρέθηκαν', { n: counts.removed })}</Badge>}
        {counts.changed > 0 && <Badge tone="accent">{tx('{n} άλλαξαν', { n: counts.changed })}</Badge>}
        {reordered && <Badge>{tx('άλλαξε η σειρά')}</Badge>}
      </div>
      {changes.map((c) => {
        if (c.kind === 'changed')
          return (
            <section key={`c-${c.after.id}`} className="action-diff-block">
              <h4 className="action-diff-title">
                <span className="action-index">{c.index + 1}</span> {label(c.after)} <span className="action-diff-tag changed">{tx('άλλαξε')}</span>
              </h4>
              <ChangedFields before={c.before} after={c.after} index={c.index} />
            </section>
          );
        const a = c.action;
        return (
          <section key={`${c.kind}-${a.id}`} className="action-diff-block">
            <h4 className="action-diff-title">
              <span className="action-index">{c.index + 1}</span> {label(a)}{' '}
              <span className={`action-diff-tag ${c.kind}`}>{c.kind === 'added' ? tx('νέα') : tx('αφαιρέθηκε')}</span>
            </h4>
            <DiffView
              oldText={c.kind === 'removed' ? serialize(a) : ''}
              newText={c.kind === 'added' ? serialize(a) : ''}
              label={`#${c.index + 1} · ${a.typeName ?? tx('Περιγραφή')}`}
            />
          </section>
        );
      })}
    </div>
  );
}
