import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, exists, ilike, inArray, isNull, notExists, or, sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import {
  rules, rulesetRules, rulesets, rulesetSteps, workflowCustomers, workflows, workflowSteps, workflowTransitions,
} from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { ListQuery, offset } from '../common/pagination';
import { setLinks } from '../common/links';
import {
  CreateStepDto, CreateTransitionDto, CreateWorkflowDto, DeleteWorkflowDto, UpdateLayoutDto, UpdateStepDto, UpdateTransitionDto, UpdateWorkflowDto,
} from './workflows.dto';
import { cleanRoles } from './workflow-markdown';

@Injectable()
export class WorkflowsService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  async list(q: ListQuery) {
    // τα φιλτρα της λιστας, οπως και στα rules
    const where = and(
      // Τα workflows αιτημάτων πελάτη ζουν μόνο μέσα στο αίτημα — ποτέ σε λίστες.
      isNull(workflows.requestId),
      q.search ? or(ilike(workflows.name, `%${q.search}%`), ilike(workflows.description, `%${q.search}%`)) : undefined,
      q.environmentId ? eq(workflows.environmentId, q.environmentId) : undefined,
      q.withoutCustomer ? notExists(this.db.select().from(workflowCustomers).where(eq(workflowCustomers.workflowId, workflows.id))) : undefined,
      q.customerId
        ? exists(this.db.select().from(workflowCustomers).where(and(eq(workflowCustomers.workflowId, workflows.id), eq(workflowCustomers.customerId, q.customerId))))
        : undefined,
    );
    // ταξινομηση αλφαβητικα με το ονομα
    const items = await this.db.select().from(workflows).where(where).orderBy(workflows.name).limit(q.pageSize).offset(offset(q));
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(workflows).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }

  async get(id: number) {
    // φερνουμε το workflow μαζι με περιβαλλον, πελατες, βηματα και το αιτημα (αν εχει)
    const wf = await this.db.query.workflows.findFirst({
      where: eq(workflows.id, id),
      with: {
        environment: true,
        customers: { with: { customer: true } },
        steps: { orderBy: [asc(workflowSteps.order)] },
        request: {
          columns: { id: true, title: true },
          with: { customer: { columns: { id: true, customerNumber: true, name: true } } },
        },
      },
    });
    if (!wf) throw new NotFoundException(`Workflow ${id} not found`);
    // αν δεν εχει αιτημα το drizzle δινει undefined, το κανουμε null για να ειναι πιο καθαρο στο frontend
    return { ...wf, customers: wf.customers.map((c) => c.customer), request: wf.request ?? null };
  }

  /** Νέο workflow μέσα σε αίτημα πελάτη (χωρίς πελάτες → δεν μπαίνει στα Workflows). */
  // το tx το περναμε απ εξω γιατι το καλει το RequestsService μεσα στο δικο του transaction
  async createForRequest(tx: Pick<DB, 'insert'>, requestId: number, name: string, trigger: string, author: string) {
    const [wf] = await tx.insert(workflows).values({ name: name.trim(), trigger: trigger.trim(), requestId }).returning({ id: workflows.id });
    await this.changes.log({ entityType: 'Workflow', entityId: wf.id, action: 'create', reason: 'Από αίτημα πελάτη', author }, tx);
    return wf.id;
  }

  /**
   * Workflow statuses (= βήματα) για επιλογή σε ruleset: όλα τα βήματα των workflows των πελατών
   * (χωρίς πελάτες → των workflows που δεν είναι αιτήματος), με το workflow τους.
   */
  async searchSteps(q: ListQuery) {
    const where = and(
      q.search ? ilike(workflowSteps.name, `%${q.search}%`) : undefined,
      q.customerIds?.length
        ? exists(this.db.select().from(workflowCustomers)
          .where(and(eq(workflowCustomers.workflowId, workflows.id), inArray(workflowCustomers.customerId, q.customerIds))))
        : isNull(workflows.requestId),
    );
    const rows = await this.db
      .select({ id: workflowSteps.id, name: workflowSteps.name, workflowId: workflows.id, workflowName: workflows.name })
      .from(workflowSteps).innerJoin(workflows, eq(workflows.id, workflowSteps.workflowId))
      .where(where).orderBy(workflows.name, workflowSteps.order, workflowSteps.id)
      .limit(q.pageSize).offset(offset(q));
    return rows.map((r) => ({ id: r.id, name: r.name, workflow: { id: r.workflowId, name: r.workflowName } }));
  }

  /**
   * Ο γράφος για το frontend (Cytoscape): nodes = βήματα, edges = μεταβάσεις,
   * και για κάθε βήμα τα rulesets που τρέχουν εκεί με τα rules τους (με σειρά).
   */
  async graph(id: number) {
    // πρωτα φερνουμε το workflow (αν δεν υπαρχει το get πεταει 404)
    const wf = await this.get(id);
    const stepIds = wf.steps.map((s) => s.id);
    // αν δεν εχει βηματα δεν εχει νοημα να κανουμε τα υπολοιπα queries
    if (!stepIds.length) return { workflow: { id: wf.id, name: wf.name }, nodes: [], edges: [] };

    const edges = await this.db.select().from(workflowTransitions).where(inArray(workflowTransitions.fromStepId, stepIds));
    // ενα μεγαλο query με joins: βημα -> ruleset -> rules του ruleset
    // leftJoin για τα rules γιατι μπορει ενα ruleset να μην εχει ακομα rules
    const rows = await this.db
      .select({
        stepId: rulesetSteps.stepId,
        rulesetId: rulesets.id, rulesetName: rulesets.name, rulesetGuard: rulesets.applyOnlyOnValidStatus,
        ruleId: rules.id, ruleName: rules.name, ruleDescription: rules.description, ruleOrder: rulesetRules.order,
      })
      .from(rulesetSteps)
      // τα αρχειοθετημένα rulesets / rules δεν φαίνονται
      .innerJoin(rulesets, and(eq(rulesets.id, rulesetSteps.rulesetId), isNull(rulesets.archivedAt)))
      .leftJoin(rulesetRules, eq(rulesetRules.rulesetId, rulesets.id))
      .leftJoin(rules, and(eq(rules.id, rulesetRules.ruleId), isNull(rules.archivedAt)))
      .where(inArray(rulesetSteps.stepId, stepIds))
      .orderBy(rulesets.name, rulesetRules.order);

    // εδω ομαδοποιουμε τις γραμμες: για καθε βημα ενα map απο rulesets, και καθε ruleset εχει τα rules του
    // το Map κραταει την σειρα που μπηκαν τα πραγματα, για αυτο δεν χαλαει η ταξινομηση
    const byStep = new Map<number, Map<number, { id: number; name: string; applyOnlyOnValidStatus: boolean; rules: any[] }>>();
    for (const r of rows) {
      const sets = byStep.get(r.stepId) ?? new Map();
      byStep.set(r.stepId, sets);
      const set = sets.get(r.rulesetId) ?? { id: r.rulesetId, name: r.rulesetName, applyOnlyOnValidStatus: r.rulesetGuard, rules: [] };
      sets.set(r.rulesetId, set);
      // αν το ruleset δεν εχει rules το ruleId ειναι null απο το leftJoin, οποτε δεν το βαζουμε
      if (r.ruleId) set.rules.push({ id: r.ruleId, name: r.ruleName, description: r.ruleDescription, order: r.ruleOrder });
    }

    return {
      workflow: { id: wf.id, name: wf.name },
      nodes: wf.steps.map((s) => ({
        id: s.id, name: s.name, order: s.order, description: s.description, x: s.posX, y: s.posY, shape: s.shape, color: s.color, rulesets: [...(byStep.get(s.id)?.values() ?? [])],
      })),
      edges: edges.map((e) => ({ id: e.id, source: e.fromStepId, target: e.toStepId, label: e.label, roles: e.roles })),
    };
  }

  /**
   * Θέσεις βημάτων στο διάγραμμα. Είναι μόνο εμφάνιση, οπότε δεν θέλει reason και δεν γράφει στο ιστορικό.
   * positions = [] δεν αλλάζει τίποτα· για επαναφορά στην αυτόματη διάταξη βλ. resetLayout.
   */
  async setLayout(id: number, dto: UpdateLayoutDto) {
    const wf = await this.get(id);
    const own = new Set(wf.steps.map((s) => s.id));
    const foreign = dto.positions.find((p) => !own.has(p.stepId));
    if (foreign) throw new BadRequestException(`Step ${foreign.stepId} does not belong to workflow ${id}`);
    await this.db.transaction(async (tx) => {
      for (const p of dto.positions) {
        await tx.update(workflowSteps).set({ posX: p.x, posY: p.y }).where(eq(workflowSteps.id, p.stepId));
      }
    });
    return this.graph(id);
  }

  async resetLayout(id: number) {
    await this.get(id); // 404 αν δεν υπαρχει
    await this.db.update(workflowSteps).set({ posX: null, posY: null }).where(eq(workflowSteps.workflowId, id));
    return this.graph(id);
  }

  async create(dto: CreateWorkflowDto, author: string) {
    const id = await this.db.transaction(async (tx) => {
      const [wf] = await tx.insert(workflows)
        .values({ name: dto.name, trigger: dto.trigger.trim(), description: dto.description, environmentId: dto.environmentId, extra: dto.extra })
        .returning();
      await setLinks(tx, workflowCustomers, workflowCustomers.workflowId, wf.id, 'customerId', 'workflowId', dto.customerIds);
      await this.changes.log({ entityType: 'Workflow', entityId: wf.id, action: 'create', reason: dto.reason, author }, tx);
      return wf.id;
    });
    return this.get(id);
  }

  async update(id: number, dto: UpdateWorkflowDto, author: string) {
    // ενα workflow αιτηματος δεν μπορει να μπει σε πελατες γιατι τοτε θα εμφανιζοταν στα Workflows
    if (dto.customerIds?.length) {
      const [current] = await this.db.select({ requestId: workflows.requestId }).from(workflows).where(eq(workflows.id, id));
      if (current?.requestId) throw new BadRequestException('A customer request workflow cannot be assigned to customers');
    }
    await this.db.transaction(async (tx) => {
      // τα customerIds δεν ειναι στηλη, τα βγαζουμε εξω και τα δινουμε στο setLinks
      const { reason, customerIds, ...fields } = dto;
      const res = await tx.update(workflows).set({ ...fields, updatedAt: new Date() }).where(eq(workflows.id, id)).returning({ id: workflows.id });
      if (!res.length) throw new NotFoundException(`Workflow ${id} not found`);
      await setLinks(tx, workflowCustomers, workflowCustomers.workflowId, id, 'customerId', 'workflowId', customerIds);
      await this.changes.log({ entityType: 'Workflow', entityId: id, action: 'update', reason, author }, tx);
    });
    return this.get(id);
  }

  async addStep(id: number, dto: CreateStepDto, author: string) {
    // το καλουμε μονο για να πεταξει 404 αν δεν υπαρχει το workflow
    await this.get(id);
    return this.db.transaction(async (tx) => {
      const [step] = await tx.insert(workflowSteps)
        .values({
          workflowId: id, name: dto.name, order: dto.order ?? 0, description: dto.description || null,
          shape: dto.shape ?? null, color: dto.color ?? null,
        }).returning();
      await this.changes.log({ entityType: 'Workflow', entityId: id, action: `add step "${dto.name}"`, author }, tx);
      return step;
    });
  }

  async updateStep(id: number, stepId: number, dto: UpdateStepDto, author: string) {
    return this.db.transaction(async (tx) => {
      const { reason, description, ...rest } = dto;
      // κενές σημειώσεις → null
      // αν δεν εστειλε description δεν το αγγιζουμε καθολου, αν εστειλε κενο το κανουμε null
      const set = { ...rest, ...(description !== undefined ? { description: description.trim() || null } : {}) };
      const [step] = await tx.update(workflowSteps).set(set)
        // ελεγχουμε και το workflowId για να μην μπορει καποιος να αλαξει βημα αλλου workflow απο λαθος url
        .where(and(eq(workflowSteps.id, stepId), eq(workflowSteps.workflowId, id))).returning();
      if (!step) throw new NotFoundException(`Step ${stepId} not found in workflow ${id}`);
      // μονο σχημα/χρωμα -> οχι στο ιστορικο (ειναι εμφανιση, οπως οι θεσεις)
      if (rest.name !== undefined || rest.order !== undefined || description !== undefined) {
        await tx.update(workflows).set({ updatedAt: new Date() }).where(eq(workflows.id, id));
        await this.changes.log({ entityType: 'Workflow', entityId: id, action: `update step "${step.name}"`, reason, author }, tx);
      }
      return step;
    });
  }

  /** Σβήνει βήμα. Οι μεταβάσεις του και η σύνδεσή του με rulesets φεύγουν (cascade)· τα rulesets μένουν. */
  /**
   * Διαγραφή workflow. Η βάση (onDelete cascade) σβήνει βήματα, μεταβάσεις, πελάτες και συνδέσεις rulesets με τα βήματα.
   * Τα rulesets / rules μένουν. Το workflow αιτήματος σβήνεται μόνο μαζί με το αίτημα. Το ιστορικό μένει.
   */
  async remove(id: number, dto: DeleteWorkflowDto, author: string) {
    return this.db.transaction(async (tx) => {
      const [wf] = await tx.select({ name: workflows.name, requestId: workflows.requestId }).from(workflows).where(eq(workflows.id, id)).for('update');
      if (!wf) throw new NotFoundException(`Workflow ${id} not found`);
      if (wf.requestId !== null) throw new BadRequestException('Το workflow ανήκει σε αίτημα πελάτη και σβήνεται μόνο μαζί με το αίτημα.');
      await tx.delete(workflows).where(eq(workflows.id, id));
      await this.changes.log({ entityType: 'Workflow', entityId: id, action: `delete "${wf.name}"`, reason: dto.reason.trim(), author }, tx);
      return { deleted: id };
    });
  }

  async removeStep(id: number, stepId: number, author: string) {
    return this.db.transaction(async (tx) => {
      const [step] = await tx.delete(workflowSteps)
        .where(and(eq(workflowSteps.id, stepId), eq(workflowSteps.workflowId, id))).returning({ name: workflowSteps.name });
      if (!step) throw new NotFoundException(`Step ${stepId} not found in workflow ${id}`);
      await tx.update(workflows).set({ updatedAt: new Date() }).where(eq(workflows.id, id));
      await this.changes.log({ entityType: 'Workflow', entityId: id, action: `delete step "${step.name}"`, author }, tx);
      return { deleted: stepId };
    });
  }

  async addTransition(id: number, dto: CreateTransitionDto, author: string) {
    const wf = await this.get(id);
    // τα ids ολων των βηματων αυτου του workflow
    const ids = new Set(wf.steps.map((s) => s.id));
    if (!ids.has(dto.fromStepId) || !ids.has(dto.toStepId)) throw new BadRequestException('Both steps must belong to this workflow');
    // μεταβαση στον εαυτο του επιτρεπεται (καποια status ξανατρεχουν στο ιδιο status)
    // υπαρχει και unique στη βαση, αλλα εδω δινουμε καθαρο 409 αντι για 500
    const [dup] = await this.db.select({ id: workflowTransitions.id }).from(workflowTransitions)
      .where(and(eq(workflowTransitions.fromStepId, dto.fromStepId), eq(workflowTransitions.toStepId, dto.toStepId)));
    if (dup) throw new ConflictException('This transition already exists');
    return this.db.transaction(async (tx) => {
      const [t] = await tx.insert(workflowTransitions).values({ ...dto, roles: cleanRoles(dto.roles ?? []) }).returning();
      await this.changes.log({ entityType: 'Workflow', entityId: id, action: `add transition ${dto.fromStepId}→${dto.toStepId}`, author }, tx);
      return t;
    });
  }

  /** Αλλαγή ρόλων σε υπάρχουσα μετάβαση. */
  async updateTransition(id: number, transitionId: number, dto: UpdateTransitionDto, author: string) {
    const wf = await this.get(id);
    const names = new Map(wf.steps.map((s) => [s.id, s.name]));
    return this.db.transaction(async (tx) => {
      const [t] = await tx.update(workflowTransitions).set({ roles: cleanRoles(dto.roles) })
        // ελεγχουμε και τα βηματα, για να μην αλλαξει μεταβαση αλλου workflow απο λαθος url
        .where(and(eq(workflowTransitions.id, transitionId), inArray(workflowTransitions.fromStepId, [...names.keys()]))).returning();
      if (!t) throw new NotFoundException(`Transition ${transitionId} not found in workflow ${id}`);
      await tx.update(workflows).set({ updatedAt: new Date() }).where(eq(workflows.id, id));
      const action = `update transition "${names.get(t.fromStepId)} → ${names.get(t.toStepId)}"`;
      await this.changes.log({ entityType: 'Workflow', entityId: id, action, reason: dto.reason, author }, tx);
      return t;
    });
  }
}
