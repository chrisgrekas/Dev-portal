// Τα workflows της εισαγωγής από myClaim: σύγκριση με τα workflows του πελάτη και εγγραφή (μέσα στο transaction της εισαγωγής).
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DB } from '../db/client';
import type { MyclaimEnv } from '../db/schema';
import { environments, workflowCustomers, workflows, workflowSteps, workflowTransitions } from '../db/schema';
import { nameKey, sameRoles } from '../workflows/workflow-markdown';
import type { MappedWorkflow } from './myclaim-map';

/** Πού πάει κάθε workflow του myClaim: σε υπάρχον workflow του πελάτη (id) ή σε νέο. */
export type WorkflowTargets = Map<string, number | 'new'>;

/** Βήμα workflow του πελάτη όπως θα είναι μετά την εισαγωγή (id null = θα δημιουργηθεί). Για τη σύνδεση των rulesets. */
/** workflowMyclaimId: από ποιο workflow του myClaim είναι το workflow του βήματος (για τα rulesets με INCLUDE / EXCLUDE) */
export interface VirtualStep { id: number | null; name: string; workflow: string; myclaimId: string | null; workflowMyclaimId: string | null }

export interface WorkflowPlanItem {
  workflow: MappedWorkflow;
  status: 'new' | 'changed' | 'same' | 'error';
  /** το υπάρχον workflow που ενημερώνεται */
  target: { id: number; name: string } | null;
  /** ταιριάζει ήδη με το myClaim ID του: δεν αλλάζει προορισμό */
  fixed: boolean;
  /** status του myClaim -> βήμα που υπάρχει */
  matched: [string, number][];
  addSteps: { id: string; name: string }[];
  addTransitions: { from: string; to: string; roles: string[]; label: string | null }[];
  updateTransitions: { id: number; roles: string[]; label: string | null }[];
  changes: string[];
  notes: string[];
}

type Reader = Pick<DB, 'select'>;
/** Το περιβάλλον όπου γράφει η εισαγωγή. */
export interface ImportTarget { env: MyclaimEnv; environmentId: number }

/**
 * Τα workflows του πελάτη σε ένα περιβάλλον. Όσα ήρθαν από το myClaim ανήκουν εκεί από όπου ήρθαν· όσα γράφτηκαν
 * στο portal ανήκουν στο test μόνο αν το λένε ρητά, αλλιώς στο prod.
 */
async function customerWorkflows(db: Reader, customerId: number, env: MyclaimEnv) {
  const all = await db.select({ id: workflows.id, name: workflows.name, myclaimId: workflows.myclaimId, myclaimEnv: workflows.myclaimEnv, environment: environments.name }).from(workflows)
    .leftJoin(environments, eq(environments.id, workflows.environmentId))
    .innerJoin(workflowCustomers, and(eq(workflowCustomers.workflowId, workflows.id), eq(workflowCustomers.customerId, customerId)))
    .where(isNull(workflows.requestId)).orderBy(workflows.id);
  const wfs = all.filter((w) => (w.myclaimId ? w.myclaimEnv : w.environment === 'test' ? 'test' : 'prod') === env);
  const ids = wfs.map((w) => w.id);
  const steps = ids.length
    ? await db.select({ id: workflowSteps.id, workflowId: workflowSteps.workflowId, name: workflowSteps.name, order: workflowSteps.order, myclaimId: workflowSteps.myclaimId })
      .from(workflowSteps).where(inArray(workflowSteps.workflowId, ids)).orderBy(asc(workflowSteps.order), asc(workflowSteps.id))
    : [];
  const stepIds = steps.map((s) => s.id);
  const transitions = stepIds.length
    ? await db.select().from(workflowTransitions).where(inArray(workflowTransitions.fromStepId, stepIds)).orderBy(workflowTransitions.id)
    : [];
  return { wfs, steps, transitions };
}

/**
 * selected: ποια workflows θα περάσουν (για τα βήματα που θα δουν τα rulesets).
 * Επιστρέφει και τα βήματα όλων των workflows του πελάτη όπως θα είναι μετά την εισαγωγή.
 */
export async function planWorkflows(db: Reader, list: MappedWorkflow[], customerId: number, targets: WorkflowTargets, selected: Set<string> | null, env: MyclaimEnv) {
  const { wfs, steps, transitions } = await customerWorkflows(db, customerId, env);
  const used = new Set<number>();
  const items = list.map((wf): WorkflowPlanItem => {
    const item: WorkflowPlanItem = {
      workflow: wf, status: 'new', target: null, fixed: false, matched: [], addSteps: [], addTransitions: [], updateTransitions: [], changes: [], notes: [],
    };
    const own = wfs.find((w) => w.myclaimId === wf.myclaimId);
    const choice = targets.get(wf.myclaimId);
    const free = wfs.filter((w) => !w.myclaimId);
    const target = own ?? (choice === 'new' ? undefined
      : choice !== undefined ? free.find((w) => w.id === choice) : free.find((w) => nameKey(w.name) === nameKey(wf.name)));
    if (choice !== undefined && choice !== 'new' && !own && !target) {
      return { ...item, status: 'error', notes: ['Το workflow που διάλεξες δεν υπάρχει ή έχει ήδη άλλο workflow του myClaim.'] };
    }
    if (target && used.has(target.id)) {
      return { ...item, status: 'error', notes: [`Το «${target.name}» έχει διαλεχτεί και για άλλο workflow.`] };
    }
    if (target) used.add(target.id);
    item.fixed = Boolean(own);
    if (!wf.transitions.length) item.notes.push('Χωρίς μεταβάσεις στο myClaim.');

    if (!target) {
      item.addSteps = wf.statuses;
      item.addTransitions = wf.transitions;
      return item;
    }
    item.target = { id: target.id, name: target.name };
    const mine = steps.filter((s) => s.workflowId === target.id);
    // πρώτα με τον αριθμό του myClaim, μετά με το όνομα (μόνο βήματα που δεν έχουν ήδη αριθμό)
    const taken = new Set<number>();
    for (const s of wf.statuses) {
      const step = mine.find((x) => x.myclaimId === s.id) ?? mine.find((x) => !x.myclaimId && !taken.has(x.id) && nameKey(x.name) === nameKey(s.name));
      if (step) {
        taken.add(step.id);
        item.matched.push([s.id, step.id]);
      } else item.addSteps.push(s);
    }
    const stepOf = new Map(item.matched);
    const mineTransitions = transitions.filter((t) => mine.some((s) => s.id === t.fromStepId));
    const seen = new Set<number>();
    for (const t of wf.transitions) {
      const old = mineTransitions.find((x) => x.fromStepId === stepOf.get(t.from) && x.toStepId === stepOf.get(t.to));
      if (!old) {
        item.addTransitions.push(t);
        continue;
      }
      seen.add(old.id);
      const label = t.label ?? old.label; // κενή ετικέτα στο myClaim δεν σβήνει ό,τι γράφτηκε στο portal
      if (!sameRoles(old.roles, t.roles) || label !== old.label) item.updateTransitions.push({ id: old.id, roles: t.roles, label });
    }
    const name = (id: string) => wf.statuses.find((s) => s.id === id)?.name ?? id;
    const newIds = item.matched.filter(([id, stepId]) => mine.find((s) => s.id === stepId)?.myclaimId !== id);
    if (!target.myclaimId) item.changes.push(`Σύνδεση με το workflow ${wf.myclaimId} του myClaim`);
    if (newIds.length) item.changes.push(`Αντιστοίχιση statuses: ${newIds.map(([id]) => name(id)).join(', ')}`);
    if (item.addSteps.length) item.changes.push(`Νέα statuses: ${item.addSteps.map((s) => s.name).join(', ')}`);
    if (item.addTransitions.length) item.changes.push(`Νέες μεταβάσεις: ${item.addTransitions.map((t) => `${name(t.from)} → ${name(t.to)}`).join(', ')}`);
    if (item.updateTransitions.length) item.changes.push(`Αλλαγή ρόλων/ετικέτας σε ${item.updateTransitions.length} μεταβάσεις`);
    const extraSteps = mine.filter((s) => !taken.has(s.id));
    const extraTransitions = mineTransitions.filter((t) => !seen.has(t.id));
    if (extraSteps.length || extraTransitions.length) {
      item.notes.push(`Μόνο στο portal (μένουν όπως είναι): ${[extraSteps.map((s) => s.name).join(', '), extraTransitions.length ? `${extraTransitions.length} μεταβάσεις` : ''].filter(Boolean).join(' · ')}`);
    }
    item.status = item.changes.length ? 'changed' : 'same';
    return item;
  });

  // τα βήματα του πελάτη όπως θα είναι, για τα rulesets
  const applied = items.filter((i) => (i.status === 'new' || i.status === 'changed') && (!selected || selected.has(i.workflow.myclaimId)));
  const willMatch = new Map(applied.flatMap((i) => i.matched.map(([id, stepId]) => [stepId, id] as const)));
  // workflow του πελάτη που θα πάρει τώρα το myClaim id του
  const willLink = new Map(applied.filter((i) => i.target).map((i) => [i.target!.id, i.workflow.myclaimId] as const));
  const virtual: VirtualStep[] = [
    ...steps.map((s) => {
      const wf = wfs.find((w) => w.id === s.workflowId)!;
      return { id: s.id, name: s.name, workflow: wf.name, myclaimId: willMatch.get(s.id) ?? s.myclaimId, workflowMyclaimId: willLink.get(wf.id) ?? wf.myclaimId };
    }),
    ...applied.flatMap((i) => i.addSteps.map((s) => ({ id: null, name: s.name, workflow: i.target?.name ?? i.workflow.name, myclaimId: s.id, workflowMyclaimId: i.workflow.myclaimId }))),
  ];
  return { items, steps: virtual, choices: wfs.map(({ id, name, myclaimId }) => ({ id, name, myclaimId })) };
}

/** Τα βήματα του πελάτη όπως είναι τώρα στη βάση (μετά την εγγραφή των workflows). */
export async function realSteps(db: Reader, customerId: number, env: MyclaimEnv): Promise<VirtualStep[]> {
  const { wfs, steps } = await customerWorkflows(db, customerId, env);
  return steps.map((s) => {
    const wf = wfs.find((w) => w.id === s.workflowId)!;
    return { id: s.id, name: s.name, workflow: wf.name, myclaimId: s.myclaimId, workflowMyclaimId: wf.myclaimId };
  });
}

/** Γράφει ένα workflow. Δεν σβήνει τίποτα: βήματα και μεταβάσεις που υπάρχουν μόνο στο portal μένουν. */
export async function applyWorkflow(tx: Pick<DB, 'select' | 'insert' | 'update'>, i: WorkflowPlanItem, customerId: number, { env, environmentId }: ImportTarget) {
  const wf = i.workflow;
  let id: number;
  if (i.target) {
    id = i.target.id;
    await tx.update(workflows).set({
      myclaimId: wf.myclaimId, myclaimEnv: env, environmentId: sql`coalesce(${workflows.environmentId}, ${environmentId})`, updatedAt: new Date(),
    }).where(eq(workflows.id, id));
  } else {
    [{ id }] = await tx.insert(workflows).values({ name: wf.name, myclaimId: wf.myclaimId, myclaimEnv: env, environmentId }).returning({ id: workflows.id });
    await tx.insert(workflowCustomers).values({ workflowId: id, customerId });
  }
  const stepOf = new Map(i.matched);
  for (const [myclaimId, stepId] of i.matched) await tx.update(workflowSteps).set({ myclaimId }).where(eq(workflowSteps.id, stepId));
  if (i.addSteps.length) {
    const [last] = await tx.select({ order: workflowSteps.order }).from(workflowSteps).where(eq(workflowSteps.workflowId, id))
      .orderBy(asc(workflowSteps.order)).then((r) => r.slice(-1));
    const first = last ? last.order + 1 : 0;
    const rows = await tx.insert(workflowSteps)
      .values(i.addSteps.map((s, n) => ({ workflowId: id, name: s.name, order: first + n, myclaimId: s.id })))
      .returning({ id: workflowSteps.id, myclaimId: workflowSteps.myclaimId });
    rows.forEach((r) => stepOf.set(r.myclaimId!, r.id));
  }
  if (i.addTransitions.length) {
    await tx.insert(workflowTransitions).values(i.addTransitions.map((t) => ({
      fromStepId: stepOf.get(t.from)!, toStepId: stepOf.get(t.to)!, roles: t.roles, label: t.label,
    })));
  }
  for (const t of i.updateTransitions) await tx.update(workflowTransitions).set({ roles: t.roles, label: t.label }).where(eq(workflowTransitions.id, t.id));
  return id;
}
