// Τα rulesets της εισαγωγής από myClaim: σύγκριση με τη βάση και εγγραφή (μέσα στο transaction του MyclaimImportService).
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { DB } from '../db/client';
import type { MyclaimEnv } from '../db/schema';
import { customers, rulesetCustomers, rulesetRules, rulesets, rulesetSteps, rules } from '../db/schema';
import type { ImportTarget, VirtualStep, WorkflowPlanItem } from './myclaim-workflows';
import { nameKey } from '../workflows/workflow-markdown';
import type { MappedRuleset, MyclaimStatus } from './myclaim-map';
import { stable } from './rules.service';

type Extra = Record<string, unknown>;

export interface RulesetPlanItem {
  ruleset: MappedRuleset;
  status: 'new' | 'changed' | 'same' | 'error';
  /** archived: ήταν αρχειοθετημένο και η εισαγωγή το επαναφέρει */
  existing: { id: number; archived: boolean } | null;
  /** myClaim ids νέων rules του αρχείου που πρέπει να περάσουν μαζί */
  needs: string[];
  trigger: string | null;
  newRules: boolean;
  newLink: boolean;
  /** για την εγγραφή: ό,τι υπήρχε από την προηγούμενη εισαγωγή (για να βγουν όσα αφαιρέθηκαν στο myClaim) */
  before: MyclaimStatus[];
  extra: Extra;
  changes: string[];
  notes: string[];
}

const SETTING_LABEL = {
  network: 'Network', triggerType: 'Trigger', moment: 'Moment', validFor: 'Valid for', library: 'Rule set library', workflows: 'Workflows',
  triggeringRoles: 'Triggering roles', clearTrafficLight: 'Clear traffic light', relevantForInvoicing: 'Relevant for invoicing',
  automatic: 'Αυτόματα', applyOnlyOnValidStatus: 'Only on valid status',
} as const;
const show = (v: string | boolean | null) => (v === null ? '—' : v === true ? 'Ναι' : v === false ? 'Όχι' : v);

/** Τρέχει το ruleset σε αυτό το workflow του myClaim; */
const runsIn = (rs: MappedRuleset, workflowMyclaimId: string | null) => {
  const scope = rs.workflowScope;
  if (!scope) return false;
  const listed = scope.workflows.some((w) => w.id === workflowMyclaimId);
  return scope.mode === 'ALL' || (scope.mode === 'INCLUDE' ? listed : !listed);
};
/** Τρέχει το ruleset στο workflow αυτού του βήματος; INCLUDE / EXCLUDE με το myClaim id του workflow. */
const inScope = (rs: MappedRuleset, st: VirtualStep) => runsIn(rs, st.workflowMyclaimId);

/**
 * Workflows του αρχείου που φέρνουν νέα βήματα με statuses του ruleset (εκεί όπου τρέχει): χωρίς αυτά
 * το ruleset δεν συνδέεται. Η φόρμα τα επιλέγει μαζί με το ruleset.
 */
export function workflowsNeeded(rs: MappedRuleset, workflowItems: WorkflowPlanItem[]) {
  return workflowItems
    .filter((w) => (w.status === 'new' || w.status === 'changed') && runsIn(rs, w.workflow.myclaimId))
    .filter((w) => w.addSteps.some((s) => rs.statuses.some((x) => x.id === s.id)))
    .map((w) => w.workflow.myclaimId);
}

/**
 * statuses του ruleset -> βήματα workflow του πελάτη: με τον αριθμό του myClaim, και με το όνομα όσα βήματα δεν έχουν αριθμό.
 * Μόνο στα workflows όπου τρέχει (όλα, ή όσα λέει το INCLUDE / EXCLUDE)· με άγνωστη ρύθμιση κανένα.
 * Όσα συνδέθηκαν με το χέρι μένουν: βγαίνει μόνο ό,τι αφαιρέθηκε στο myClaim από την προηγούμενη εισαγωγή.
 */
export function stepLinks(rs: MappedRuleset, before: MyclaimStatus[], steps: VirtualStep[], linked: Set<number>) {
  const is = (s: { id: string; name: string | null }, st: VirtualStep) =>
    st.myclaimId ? st.myclaimId === s.id : s.name !== null && nameKey(s.name) === nameKey(st.name);
  const add = steps.filter((st) => inScope(rs, st) && (st.id === null || !linked.has(st.id)) && rs.statuses.some((s) => is(s, st)));
  const gone = before.filter((b) => !rs.statuses.some((s) => s.id === b.id));
  const remove = steps.filter((st) => st.id !== null && linked.has(st.id) && gone.some((s) => is(s, st)) && !rs.statuses.some((s) => is(s, st)));
  const unmatched = rs.statuses.filter((s) => !steps.some((st) => inScope(rs, st) && is(s, st)));
  return { add, remove, unmatched };
}

/**
 * importable: νέα rules του ίδιου αρχείου που μπορούν να περάσουν (myClaim id -> όνομα).
 * steps: τα βήματα του πελάτη όπως θα είναι μετά την εισαγωγή των workflows.
 */
export async function planRulesets(db: Pick<DB, 'select'>, list: MappedRuleset[], customerId: number, importable: Map<string, string>, steps: VirtualStep[], env: MyclaimEnv) {
  if (!list.length) return [];
  const found = await db.select().from(rulesets).where(and(eq(rulesets.myclaimEnv, env), inArray(rulesets.myclaimId, list.map((r) => r.myclaimId))));
  const foundIds = found.map((r) => r.id);
  const current = foundIds.length
    ? await db.select({ rulesetId: rulesetRules.rulesetId, myclaimId: rules.myclaimId, name: rules.name }).from(rulesetRules)
      .innerJoin(rules, eq(rules.id, rulesetRules.ruleId)).where(inArray(rulesetRules.rulesetId, foundIds))
      .orderBy(asc(rulesetRules.rulesetId), asc(rulesetRules.order), asc(rulesetRules.ruleId))
    : [];
  const links = foundIds.length
    ? await db.select({ rulesetId: rulesetCustomers.rulesetId, customerId: customers.id, name: customers.name }).from(rulesetCustomers)
      .innerJoin(customers, eq(customers.id, rulesetCustomers.customerId)).where(inArray(rulesetCustomers.rulesetId, foundIds)).orderBy(customers.id)
    : [];
  const wanted = [...new Set(list.flatMap((r) => r.ruleIds))];
  const known = new Set(wanted.length
    ? (await db.select({ id: rules.myclaimId }).from(rules).where(and(eq(rules.myclaimEnv, env), inArray(rules.myclaimId, wanted)))).map((r) => r.id!)
    : []);
  // μόνο στο prod: myClaim ID γραμμένο στη φόρμα είναι πάντα του prod
  const manual = env !== 'prod' ? [] : await db.select({ id: rulesets.id, name: rulesets.name }).from(rulesets)
    .innerJoin(rulesetCustomers, and(eq(rulesetCustomers.rulesetId, rulesets.id), eq(rulesetCustomers.customerId, customerId)))
    .where(isNull(rulesets.myclaimId)).orderBy(rulesets.id);

  const links2 = foundIds.length ? await db.select().from(rulesetSteps).where(inArray(rulesetSteps.rulesetId, foundIds)) : [];

  return list.map((rs): RulesetPlanItem => {
    const old = found.find((r) => r.myclaimId === rs.myclaimId);
    const oldExtra = (old?.extra ?? {}) as Extra;
    const oldMyclaim = oldExtra.myclaim as Extra | undefined;
    const item: RulesetPlanItem = {
      ruleset: rs, status: 'new', existing: old ? { id: old.id, archived: Boolean(old.archivedAt) } : null,
      needs: rs.ruleIds.filter((id) => !known.has(id) && importable.has(id)),
      // χωρίς event στο myClaim μένει ό,τι έγραψε κάποιος στο portal, εκτός αν το είχε φέρει προηγούμενη εισαγωγή
      trigger: rs.event || (oldMyclaim?.events ? null : old?.trigger ?? null),
      newRules: true, newLink: true, before: [], extra: { ...oldExtra, myclaim: rs.extra }, changes: [], notes: [],
    };
    const missing = rs.ruleIds.filter((id) => !known.has(id) && !importable.has(id));
    const error = rs.error ?? (missing.length ? `Λείπουν rules από το portal και από το αρχείο (myClaim ID): ${missing.join(', ')}` : null);
    if (error) return { ...item, status: 'error', notes: [error] };

    if (item.needs.length) item.notes.push(`Περνούν μαζί τα rules: ${item.needs.map((id) => importable.get(id)).join(', ')}`);

    // οι πρώτες εισαγωγές είχαν μόνο αριθμούς
    item.before = (Array.isArray(oldMyclaim?.statuses) ? oldMyclaim.statuses : []).filter((b): b is MyclaimStatus => typeof b === 'object' && b !== null);
    const linked = new Set(links2.filter((l) => l.rulesetId === old?.id).map((l) => l.stepId));
    const { add, remove, unmatched } = stepLinks(rs, item.before, steps, linked);
    const path = (l: VirtualStep[]) => l.map((s) => `${s.workflow} › ${s.name}`).join(', ');
    if (rs.statuses.length) {
      const label = (s: MyclaimStatus) => s.name ?? `#${s.id}`;
      item.notes.push(`Statuses στο myClaim: ${rs.statuses.map(label).join(', ')}`);
      if (add.length) item.notes.push(`Συνδέεται με: ${path(add)}`);
      const scope = rs.workflowScope;
      const wfName = (w: { id: string; name: string | null }) => (w.name ? `«${w.name}» (${w.id})` : `myClaim workflow ${w.id}`);
      if (!scope) item.notes.push('Άγνωστο σε ποια workflows τρέχει: η σύνδεση με statuses γίνεται με το χέρι.');
      else if (scope.mode !== 'ALL') {
        item.notes.push(`${scope.mode === 'INCLUDE' ? 'Τρέχει μόνο στα workflows' : 'Τρέχει σε όλα τα workflows εκτός από'}: ${scope.workflows.map(wfName).join(', ')}`);
        const missing = scope.mode === 'INCLUDE' ? scope.workflows.filter((w) => !steps.some((st) => st.workflowMyclaimId === w.id)) : [];
        if (missing.length) item.notes.push(`Δεν έχουν εισαχθεί στο portal: ${missing.map(wfName).join(', ')}· εκεί δεν συνδέεται.`);
      }
      if (scope && unmatched.length) item.notes.push(`Δεν υπάρχουν σε workflow του πελάτη: ${unmatched.map(label).join(', ')}`);
    }
    if (!old) {
      const twin = manual.find((m) => nameKey(m.name) === nameKey(rs.name));
      if (twin) item.notes.push(`Υπάρχει ήδη ruleset με το ίδιο όνομα χωρίς myClaim ID (#${twin.id}). Για να ενημερωθεί εκείνο, βάλε του πρώτα myClaim ID ${rs.myclaimId}.`);
      return item;
    }

    if (old.name !== rs.name) item.changes.push(`Όνομα: ${old.name} → ${rs.name}`);
    for (const k of Object.keys(SETTING_LABEL) as (keyof typeof SETTING_LABEL)[]) {
      if (old[k] !== rs.settings[k]) item.changes.push(`${SETTING_LABEL[k]}: ${show(old[k])} → ${show(rs.settings[k])}`);
    }
    if (old.trigger !== item.trigger) item.changes.push(`Event: ${show(old.trigger)} → ${show(item.trigger)}`);
    const mine = current.filter((r) => r.rulesetId === old.id);
    item.newRules = stable(mine.map((r) => r.myclaimId)) !== stable(rs.ruleIds);
    if (item.newRules) {
      item.changes.push('Rules ή σειρά τους');
      const removed = mine.filter((r) => !r.myclaimId || !rs.ruleIds.includes(r.myclaimId)).map((r) => r.name);
      if (removed.length) item.notes.push(`Βγαίνουν από το ruleset: ${removed.join(', ')}`);
    }
    if (add.length) item.changes.push('Σύνδεση με statuses');
    if (remove.length) item.changes.push(`Αποσύνδεση από: ${path(remove)}`);
    if (stable(oldMyclaim) !== stable(rs.extra)) item.changes.push('Στοιχεία myClaim (ενεργό, statuses, επιλογές)');
    const owners = links.filter((l) => l.rulesetId === old.id);
    item.newLink = !owners.some((l) => l.customerId === customerId);
    if (item.newLink) item.changes.push('Σύνδεση με τον πελάτη');
    if (old.archivedAt) item.changes.push('Επαναφορά: είναι αρχειοθετημένο (διαγραμμένο) στο portal');
    const others = owners.filter((l) => l.customerId !== customerId).map((l) => l.name);
    if (others.length && item.changes.length) item.notes.push(`Το χρησιμοποιούν και: ${others.join(', ')}`);
    item.status = item.changes.length ? 'changed' : 'same';
    return item;
  });
}

/** Γράφει ένα ruleset. Τα rules του υπάρχουν ήδη. Η περιγραφή δεν αλλάζει. */
/** steps: τα βήματα του πελάτη στη βάση, αφού γράφτηκαν τα workflows. */
export async function applyRuleset(tx: Pick<DB, 'select' | 'insert' | 'update' | 'delete'>, i: RulesetPlanItem, customerId: number, steps: VirtualStep[], target: ImportTarget) {
  const { ruleset: rs } = i;
  const values = { name: rs.name, ...rs.settings, trigger: i.trigger, extra: i.extra };
  let id: number;
  if (i.existing) {
    id = i.existing.id;
    await tx.update(rulesets).set({ ...values, archivedAt: null, updatedAt: new Date() }).where(eq(rulesets.id, id));
  } else {
    [{ id }] = await tx.insert(rulesets).values({ ...values, myclaimId: rs.myclaimId, myclaimEnv: target.env, environmentId: target.environmentId }).returning({ id: rulesets.id });
  }
  if (i.newLink) await tx.insert(rulesetCustomers).values({ rulesetId: id, customerId });
  const linked = new Set((await tx.select({ stepId: rulesetSteps.stepId }).from(rulesetSteps).where(eq(rulesetSteps.rulesetId, id))).map((l) => l.stepId));
  const { add, remove } = stepLinks(rs, i.before, steps, linked);
  if (add.length) await tx.insert(rulesetSteps).values(add.map((s) => ({ rulesetId: id, stepId: s.id! })));
  if (remove.length) await tx.delete(rulesetSteps).where(and(eq(rulesetSteps.rulesetId, id), inArray(rulesetSteps.stepId, remove.map((s) => s.id!))));
  if (i.newRules) {
    await tx.delete(rulesetRules).where(eq(rulesetRules.rulesetId, id));
    if (rs.ruleIds.length) {
      const rows = await tx.select({ id: rules.id, myclaimId: rules.myclaimId }).from(rules).where(and(eq(rules.myclaimEnv, target.env), inArray(rules.myclaimId, rs.ruleIds)));
      const byId = new Map(rows.map((r) => [r.myclaimId, r.id]));
      await tx.insert(rulesetRules).values(rs.ruleIds.map((m, order) => ({ rulesetId: id, ruleId: byId.get(m)!, order })));
    }
  }
  return id;
}
