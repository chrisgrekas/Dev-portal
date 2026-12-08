import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { rulesetSteps, workflowCustomers, workflows, workflowSteps, workflowTransitions } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { setLinks } from '../common/links';
import type { ImportWorkflowDto, PreviewImportDto } from './workflows.dto';
import { WorkflowsService } from './workflows.service';
import { MarkdownError, nameKey, ParsedWorkflow, parseWorkflowMarkdown, sameRoles, squash, toWorkflowMarkdown } from './workflow-markdown';

type Reader = Pick<DB, 'select' | 'execute'>;
interface State {
  id: number;
  name: string;
  trigger: string | null;
  steps: { id: number; name: string; order: number; rulesetCount: number }[];
  transitions: { id: number; fromStepId: number; toStepId: number; roles: string[] }[];
  token: string;
}

/**
 * Εισαγωγή / ενημέρωση workflow από markdown (μορφή: βλ. workflow-markdown.ts).
 * Οι καταστάσεις ταιριάζουν με το όνομα: όσες υπάρχουν ΔΕΝ ξαναφτιάχνονται, οπότε κρατούν θέση, σχήμα, χρώμα,
 * σημειώσεις και rulesets. Ό,τι λείπει από το αρχείο μένει, εκτός αν ζητηθεί deleteMissing.
 */
@Injectable()
export class WorkflowImportService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService, private workflowsSvc: WorkflowsService) {}

  async export(id: number) {
    return { markdown: toWorkflowMarkdown(await this.load(this.db, id)) };
  }

  /** Τι θα άλλαζε. Δεν γράφει τίποτα. */
  async preview(dto: PreviewImportDto) {
    const state = dto.workflowId ? await this.load(this.db, dto.workflowId) : null;
    const plan = this.plan(parseWorkflowMarkdown(dto.markdown), state);
    if (!plan.errors.length) return plan;
    // με λάθη στο αρχείο η σύγκριση θα ήταν μισή και παραπλανητική: επιστρέφονται μόνο τα λάθη
    return {
      ...plan, name: null, trigger: null, hasChanges: false,
      steps: { added: [], missing: [] }, transitions: { added: [], changed: [], missing: [] },
    };
  }

  /** Όλα σε ένα transaction: ή εφαρμόζονται όλα ή τίποτα. */
  async apply(dto: ImportWorkflowDto, author: string) {
    const parsed = parseWorkflowMarkdown(dto.markdown);
    const id = await this.db.transaction(async (tx) => {
      if (dto.workflowId) await this.lock(tx, dto.workflowId);
      const state = dto.workflowId ? await this.load(tx, dto.workflowId) : null;
      // αν άλλαξε κάτι μετά την προεπισκόπηση, ο χρήστης θα επιβεβαίωνε κάτι που δεν είδε
      if (state && dto.token !== state.token) throw new ConflictException('Workflow changed since the preview');
      const plan = this.plan(parsed, state);
      if (plan.errors.length) {
        throw new BadRequestException(plan.errors.map((e) => (e.line ? `Γραμμή ${e.line}: ${e.message}` : e.message)));
      }
      const { reason } = dto;
      const log = (entityId: number, action: string) => this.changes.log({ entityType: 'Workflow', entityId, action, reason, author }, tx);

      let workflowId: number;
      if (state) {
        workflowId = state.id;
        const removes = dto.deleteMissing && (plan.steps.missing.length > 0 || plan.transitions.missing.length > 0);
        if (!plan.hasChanges && !removes) throw new BadRequestException('Nothing to change');
        await tx.update(workflows)
          .set({ name: plan.name?.to, trigger: plan.trigger?.to, updatedAt: new Date() }) // undefined = δεν αλλάζει
          .where(eq(workflows.id, workflowId));
        await log(workflowId, 'import markdown');
      } else {
        const [wf] = await tx.insert(workflows)
          .values({ name: parsed.name!, trigger: parsed.trigger, environmentId: dto.environmentId }).returning({ id: workflows.id });
        workflowId = wf.id;
        await setLinks(tx, workflowCustomers, workflowCustomers.workflowId, workflowId, 'customerId', 'workflowId', dto.customerIds);
        await log(workflowId, 'create');
      }

      if (dto.deleteMissing) {
        const transitionIds = plan.transitions.missing.map((t) => t.id);
        const stepIds = plan.steps.missing.map((s) => s.id);
        if (transitionIds.length) await tx.delete(workflowTransitions).where(inArray(workflowTransitions.id, transitionIds));
        if (stepIds.length) await tx.delete(workflowSteps).where(inArray(workflowSteps.id, stepIds));
        for (const s of plan.steps.missing) await log(workflowId, `delete step "${s.name}"`);
      }

      const ids = new Map((state?.steps ?? []).map((s) => [nameKey(s.name), s.id]));
      if (plan.steps.added.length) {
        // τα νέα μπαίνουν μετά τα υπάρχοντα
        const first = state?.steps.length ? Math.max(...state.steps.map((s) => s.order)) + 1 : 0;
        const rows = await tx.insert(workflowSteps)
          .values(plan.steps.added.map((name, i) => ({ workflowId, name, order: first + i })))
          .returning({ id: workflowSteps.id, name: workflowSteps.name });
        rows.forEach((r) => ids.set(nameKey(r.name), r.id));
      }
      if (plan.transitions.added.length) {
        await tx.insert(workflowTransitions).values(plan.transitions.added.map((t) => ({
          fromStepId: ids.get(nameKey(t.from))!, toStepId: ids.get(nameKey(t.to))!, roles: t.roles,
        })));
      }
      for (const t of plan.transitions.changed) {
        await tx.update(workflowTransitions).set({ roles: t.after }).where(eq(workflowTransitions.id, t.id));
      }
      return workflowId;
    });
    return this.workflowsSvc.get(id);
  }

  /** Σύγκριση αρχείου με το υπάρχον workflow (null = νέο). */
  private plan(parsed: ParsedWorkflow, state: State | null) {
    const errors: MarkdownError[] = [...parsed.errors];
    if (!state && !parsed.name) errors.push({ line: null, message: 'Λείπει το όνομα: «# Workflow: …».' });
    if (!state && !parsed.trigger) errors.push({ line: null, message: 'Λείπει το «Trigger: …» (πότε ενεργοποιείται).' });

    const current = state?.steps ?? [];
    const count = new Map<string, number>();
    for (const s of current) count.set(nameKey(s.name), (count.get(nameKey(s.name)) ?? 0) + 1);
    for (const n of parsed.steps) {
      if ((count.get(nameKey(n)) ?? 0) > 1) {
        errors.push({ line: null, message: `Το workflow έχει ήδη πολλές καταστάσεις με όνομα «${n}». Δώσε τους πρώτα διαφορετικά ονόματα.` });
      }
    }

    const stepName = new Map(current.map((s) => [s.id, s.name]));
    const pair = (t: { from: string; to: string }) => JSON.stringify([nameKey(t.from), nameKey(t.to)]);
    const existing = (state?.transitions ?? []).map((t) => ({
      id: t.id, from: stepName.get(t.fromStepId) ?? '', to: stepName.get(t.toStepId) ?? '', roles: t.roles,
    }));
    const existingByPair = new Map(existing.map((t) => [pair(t), t]));
    const pairsInFile = new Set(parsed.transitions.map(pair));
    const stepsInFile = new Set(parsed.steps.map(nameKey));

    const steps = {
      added: parsed.steps.filter((n) => !count.has(nameKey(n))),
      missing: current.filter((s) => !stepsInFile.has(nameKey(s.name))).map(({ id, name, rulesetCount }) => ({ id, name, rulesetCount })),
    };
    const transitions = {
      added: parsed.transitions.filter((t) => !existingByPair.has(pair(t))),
      changed: parsed.transitions.flatMap((t) => {
        const old = existingByPair.get(pair(t));
        return old && !sameRoles(old.roles, t.roles) ? [{ id: old.id, from: old.from, to: old.to, before: old.roles, after: t.roles }] : [];
      }),
      missing: existing.filter((t) => !pairsInFile.has(pair(t))),
    };
    // όνομα / trigger: αλλάζουν μόνο αν γράφτηκαν στο αρχείο
    const diff = (from: string | null, to: string | null) => (state && to && squash(from ?? '') !== to ? { from, to } : null);
    const name = diff(state?.name ?? null, parsed.name);
    const trigger = diff(state?.trigger ?? null, parsed.trigger);
    return {
      errors, name, trigger, steps, transitions, token: state?.token ?? null,
      hasChanges: Boolean(!state || name || trigger || steps.added.length || transitions.added.length || transitions.changed.length),
    };
  }

  /**
   * Κλειδώνει workflow, βήματα και μεταβάσεις μέχρι το τέλος του transaction. Νέα βήματα, μεταβάσεις και συνδέσεις
   * ruleset περιμένουν κι αυτά, γιατί το foreign key τους θέλει κλείδωμα στις ίδιες γραμμές.
   */
  private async lock(tx: Reader, id: number) {
    await tx.execute(sql`select id from workflows where id = ${id} for update`);
    await tx.execute(sql`select id from workflow_steps where workflow_id = ${id} order by id for update`);
    await tx.execute(sql`
      select t.id from workflow_transitions t join workflow_steps s on s.id = t.from_step_id
      where s.workflow_id = ${id} order by t.id for update of t`);
  }

  /** Το workflow όπως είναι τώρα, με token = hash όσων επηρεάζουν τη σύγκριση. */
  private async load(db: Reader, id: number): Promise<State> {
    const [wf] = await db.select({ id: workflows.id, name: workflows.name, trigger: workflows.trigger }).from(workflows).where(eq(workflows.id, id));
    if (!wf) throw new NotFoundException(`Workflow ${id} not found`);
    const rows = await db.select({ id: workflowSteps.id, name: workflowSteps.name, order: workflowSteps.order })
      .from(workflowSteps).where(eq(workflowSteps.workflowId, id)).orderBy(asc(workflowSteps.order), asc(workflowSteps.id));
    const stepIds = rows.map((s) => s.id);
    const transitions = stepIds.length
      ? await db.select({
        id: workflowTransitions.id, fromStepId: workflowTransitions.fromStepId, toStepId: workflowTransitions.toStepId, roles: workflowTransitions.roles,
      }).from(workflowTransitions).where(inArray(workflowTransitions.fromStepId, stepIds)).orderBy(asc(workflowTransitions.id))
      : [];
    const links = stepIds.length
      ? await db.select({ stepId: rulesetSteps.stepId }).from(rulesetSteps).where(inArray(rulesetSteps.stepId, stepIds))
      : [];
    const steps = rows.map((s) => ({ ...s, rulesetCount: links.filter((l) => l.stepId === s.id).length }));
    const token = createHash('sha256').update(JSON.stringify([wf, steps, transitions])).digest('hex');
    return { ...wf, steps, transitions, token };
  }
}
