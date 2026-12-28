import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { customers, environments, ruleCustomers, ruleEnvironments, rules, rulesets, ruleVersions, workflows } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { MappedRule, parseMyclaimFile } from './myclaim-map';
import { applyRuleset, planRulesets, workflowsNeeded } from './myclaim-rulesets';
import { applyWorkflow, planWorkflows, realSteps, WorkflowTargets } from './myclaim-workflows';
import type { ApplyMyclaimDto, PreviewMyclaimDto } from './myclaim-import.dto';
import { RulesService, sameContent, stable, VersionContent } from './rules.service';
import type { RuleAction } from '../db/schema';

type Reader = Pick<DB, 'select' | 'selectDistinctOn'>;
type Extra = Record<string, unknown>;

interface PlanItem {
  rule: MappedRule;
  status: 'new' | 'changed' | 'same' | 'error';
  /** archived: ήταν αρχειοθετημένο και η εισαγωγή το επαναφέρει */
  existing: { id: number; version: number; archived: boolean } | null;
  content: VersionContent | null;
  /** τι ακριβώς γράφεται σε υπάρχον rule */
  newVersion: boolean;
  newMeta: boolean;
  newLink: boolean;
  extra: Extra;
  changes: string[];
  notes: string[];
}

/**
 * Εισαγωγή rules, workflows και rulesets ενός πελάτη από το αρχείο του σελιδοδείκτη (βλ. apps/web/src/lib/myclaimExport.ts).
 * Ταίριασμα με το myclaimId μέσα στο ίδιο περιβάλλον (prod / test): μια εισαγωγή δεν αγγίζει ποτέ το άλλο. Δεν σβήνει ποτέ τίποτα: ό,τι λείπει από το αρχείο μένει όπως είναι.
 */
@Injectable()
export class MyclaimImportService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService, private rulesSvc: RulesService) {}

  /** Τι θα άλλαζε. Δεν γράφει τίποτα. */
  async preview(buffer: Buffer, dto: PreviewMyclaimDto) {
    const file = parseMyclaimFile(buffer);
    const { items, rulesetItems, workflowItems, choices, token } = await this.plan(this.db, file, dto);
    return {
      token,
      environment: file.env,
      exportedAt: file.exportedAt,
      warnings: file.warnings,
      items: items.map((i) => ({
        myclaimId: i.rule.myclaimId, name: i.rule.name, active: i.rule.active, status: i.status, ruleId: i.existing?.id ?? null,
        actionCount: i.rule.actions.length, changes: i.changes, notes: i.notes,
      })),
      workflows: workflowItems.map((i) => ({
        myclaimId: i.workflow.myclaimId, name: i.workflow.name, active: true, status: i.status, target: i.target, fixed: i.fixed,
        statusCount: i.workflow.statuses.length, transitionCount: i.workflow.transitions.length, changes: i.changes, notes: i.notes,
      })),
      /** τα workflows του πελάτη, για την επιλογή «ενημέρωση του…» */
      workflowChoices: choices,
      rulesets: rulesetItems.map((i) => ({
        myclaimId: i.ruleset.myclaimId, name: i.ruleset.name, active: i.ruleset.active, status: i.status, rulesetId: i.existing?.id ?? null,
        ruleCount: i.ruleset.ruleIds.length, needs: i.needs, needsWorkflows: workflowsNeeded(i.ruleset, workflowItems), changes: i.changes, notes: i.notes,
      })),
    };
  }

  /** Όλα σε ένα transaction: ή περνούν όλα τα επιλεγμένα ή κανένα. */
  async apply(buffer: Buffer, dto: ApplyMyclaimDto, author: string) {
    const file = parseMyclaimFile(buffer);
    const ids = (s?: string) => new Set((s ?? '').split(',').filter(Boolean));
    const selected = ids(dto.selected);
    const selectedRulesets = ids(dto.selectedRulesets);
    const selectedWorkflows = ids(dto.selectedWorkflows);
    if (!selected.size && !selectedRulesets.size && !selectedWorkflows.size) throw new BadRequestException('Invalid selection');
    const { reason } = dto;
    return this.db.transaction(async (tx) => {
      // μία εισαγωγή τη φορά· τα υπάρχοντα rules κλειδώνουν ώστε να μην μπει άλλη έκδοση στο μεταξύ
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('myclaim-import'))`);
      for (const [table, list] of [[rules, file.rules], [rulesets, file.rulesets], [workflows, file.workflows]] as const) {
        if (list.length) await tx.select({ id: table.id }).from(table).where(and(eq(table.myclaimEnv, file.env), inArray(table.myclaimId, list.map((r) => r.myclaimId)))).orderBy(table.id).for('update');
      }

      const { items, rulesetItems, workflowItems, token, customer } = await this.plan(tx, file, { ...dto, selectedWorkflows: dto.selectedWorkflows ?? '' });
      if (token !== dto.token) throw new ConflictException('Rules changed since the preview');
      const todo = items.filter((i) => selected.has(i.rule.myclaimId));
      if (todo.length !== selected.size || todo.some((i) => i.status === 'same' || i.status === 'error')) {
        throw new BadRequestException('Invalid selection');
      }
      const workflowsTodo = workflowItems.filter((i) => selectedWorkflows.has(i.workflow.myclaimId));
      if (workflowsTodo.length !== selectedWorkflows.size || workflowsTodo.some((i) => i.status === 'same' || i.status === 'error')) {
        throw new BadRequestException('Invalid selection');
      }
      const rulesetsTodo = rulesetItems.filter((i) => selectedRulesets.has(i.ruleset.myclaimId));
      if (rulesetsTodo.length !== selectedRulesets.size || rulesetsTodo.some((i) => i.status === 'same' || i.status === 'error')) {
        throw new BadRequestException('Invalid selection');
      }
      // κανένα ruleset δεν περνά μισό: όσα νέα rules χρειάζεται πρέπει να μπουν μαζί του
      const without = rulesetsTodo.find((i) => i.needs.some((r) => !selected.has(r)));
      if (without) throw new BadRequestException(`Το ruleset «${without.ruleset.name}» χρειάζεται rules που δεν έχουν επιλεγεί.`);

      // το περιβάλλον υπάρχει ήδη από το migration· εδώ μόνο αν έχει λείψει
      await tx.insert(environments).values({ name: file.env }).onConflictDoNothing();
      const [{ id: environmentId }] = await tx.select({ id: environments.id }).from(environments).where(eq(environments.name, file.env));
      const target = { env: file.env, environmentId };

      const result = { created: 0, updated: 0 };
      // πρώτα οι γραμμές των νέων rules, ώστε ένα «Apply Rule» να δείχνει και σε rule που μπαίνει τώρα
      const created = new Map<string, number>();
      for (const i of todo.filter((x) => !x.existing)) {
        const [r] = await tx.insert(rules)
          .values({ name: i.rule.name, myclaimId: i.rule.myclaimId, myclaimEnv: file.env, source: 'sync', extra: i.extra }).returning({ id: rules.id });
        created.set(i.rule.myclaimId, r.id);
      }
      for (const i of todo) {
        const log = (entityId: number, action: string) => this.changes.log({ entityType: 'Rule', entityId, action, reason, author }, tx);
        const content = linkNewRules(i, created, file.rules);
        const version = { ...content, reason, author, source: 'sync' as const };
        if (!i.existing) {
          const id = created.get(i.rule.myclaimId)!;
          await tx.insert(ruleCustomers).values({ ruleId: id, customerId: customer.id });
          await tx.insert(ruleEnvironments).values({ ruleId: id, environmentId });
          await tx.insert(ruleVersions).values({ ruleId: id, version: 1, ...version });
          await log(id, 'create');
          result.created++;
          continue;
        }
        const { id } = i.existing;
        await tx.update(rules).set({ name: i.rule.name, source: 'sync', extra: i.extra, archivedAt: null, updatedAt: new Date() }).where(eq(rules.id, id));
        if (i.existing.archived) await log(id, 'restore');
        if (i.newLink) await tx.insert(ruleCustomers).values({ ruleId: id, customerId: customer.id });
        if (i.newMeta || i.newLink) await log(id, 'update');
        if (i.newVersion || content !== i.content) {
          await tx.insert(ruleVersions).values({ ruleId: id, version: i.existing.version + 1, ...version });
          await log(id, `version ${i.existing.version + 1}`);
        }
        result.updated++;
      }
      for (const i of workflowsTodo) {
        const id = await applyWorkflow(tx, i, customer.id, target);
        await this.changes.log({ entityType: 'Workflow', entityId: id, action: i.target ? 'import myclaim' : 'create', reason, author }, tx);
        result[i.target ? 'updated' : 'created']++;
      }
      const steps = rulesetsTodo.length ? await realSteps(tx, customer.id, file.env) : [];
      for (const i of rulesetsTodo) {
        const id = await applyRuleset(tx, i, customer.id, steps, target);
        if (i.existing?.archived) await this.changes.log({ entityType: 'Ruleset', entityId: id, action: 'restore', reason, author }, tx);
        await this.changes.log({ entityType: 'Ruleset', entityId: id, action: i.existing ? 'update' : 'create', reason, author }, tx);
        result[i.existing ? 'updated' : 'created']++;
      }
      return result;
    });
  }

  private async plan(db: Reader, file: ReturnType<typeof parseMyclaimFile>, dto: PreviewMyclaimDto) {
    const { customerNumber } = dto;
    const [customer] = await db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, customerNumber));
    if (!customer) throw new NotFoundException(`Customer ${customerNumber} not found`);
    // ο αριθμός γράφεται στο αρχείο την ώρα της εξαγωγής: πιάνει το λάθος αρχείο σε λάθος πελάτη
    if (file.customerNumber !== customerNumber) {
      throw new BadRequestException(`Το αρχείο είναι για τον πελάτη ${file.customerNumber || '(χωρίς αριθμό)'}, όχι για τον ${customerNumber}.`);
    }
    const ids = file.rules.map((r) => r.myclaimId);
    const found = ids.length ? await db.select().from(rules).where(and(eq(rules.myclaimEnv, file.env), inArray(rules.myclaimId, ids))) : [];
    const foundIds = found.map((r) => r.id);
    const latest = foundIds.length
      ? await db.selectDistinctOn([ruleVersions.ruleId]).from(ruleVersions).where(inArray(ruleVersions.ruleId, foundIds))
        .orderBy(ruleVersions.ruleId, desc(ruleVersions.version))
      : [];
    const links = foundIds.length
      ? await db.select({ ruleId: ruleCustomers.ruleId, customerId: customers.id, name: customers.name }).from(ruleCustomers)
        .innerJoin(customers, eq(customers.id, ruleCustomers.customerId)).where(inArray(ruleCustomers.ruleId, foundIds)).orderBy(customers.id)
      : [];
    // rules του πελάτη που γράφτηκαν με το χέρι χωρίς myClaim ID: πιθανά διπλά.
    // Μόνο στο prod: myClaim ID γραμμένο στη φόρμα είναι πάντα του prod.
    const manual = file.env !== 'prod' ? [] : await db.select({ id: rules.id, name: rules.name }).from(rules)
      .innerJoin(ruleCustomers, and(eq(ruleCustomers.ruleId, rules.id), eq(ruleCustomers.customerId, customer.id)))
      .where(isNull(rules.myclaimId)).orderBy(rules.id);
    const key = (s: string) => s.trim().toLocaleLowerCase('el');
    // τα rules που καλεί ένα «Apply Rule», με το myClaim id τους: όσα υπάρχουν ήδη στο portal γίνονται link
    const refIds = [...new Set(file.rules.flatMap((r) => Object.values(r.ruleRefs)))];
    const refRows = refIds.length ? await db.select({ id: rules.id, myclaimId: rules.myclaimId }).from(rules).where(and(eq(rules.myclaimEnv, file.env), inArray(rules.myclaimId, refIds))) : [];
    const portalIds = new Map(refRows.map((r) => [r.myclaimId!, r.id]));
    const inFile = new Set(file.rules.map((r) => r.myclaimId));

    const items: PlanItem[] = [];
    for (const rule of file.rules) {
      const old = found.find((r) => r.myclaimId === rule.myclaimId);
      const oldExtra = (old?.extra ?? {}) as Extra;
      const item: PlanItem = {
        rule, status: 'new', existing: null, content: null, newVersion: false, newMeta: false, newLink: false,
        extra: { ...oldExtra, myclaim: rule.extra }, changes: [], notes: [],
      };
      items.push(item);
      if (rule.error) {
        item.status = 'error';
        item.notes.push(rule.error);
        continue;
      }
      const v = latest.find((x) => x.ruleId === old?.id);
      // οι περιγραφές που γράφτηκαν στο portal μένουν στην ίδια ενέργεια· αλλιώς μπαίνει αυτή του mapper (π.χ. όνομα προτύπου). Ίδια και ο ελεύθερος κώδικας.
      const descriptions = new Map((v?.actions ?? []).map((a) => [a.id, a.description]));
      item.content = await this.rulesSvc.normalize({
        code: v?.code, triggerCondition: rule.triggerCondition,
        actions: rule.actions.map((a) => ({ ...withTarget(a, rule.ruleRefs[a.id], portalIds), description: descriptions.get(a.id) || a.description })),
      });
      const later = [...new Set(Object.values(rule.ruleRefs).filter((ref) => !portalIds.has(ref) && inFile.has(ref)))];
      if (later.length) {
        const names = later.map((ref) => `«${file.rules.find((r) => r.myclaimId === ref)!.name}»`).join(', ');
        item.notes.push(`Το «Apply Rule» δείχνει σε ${names}, που δεν υπάρχει ακόμη στο portal· θα γίνει link αν το εισαγάγεις μαζί.`);
      }
      if (!old) {
        const twin = manual.find((m) => key(m.name) === key(rule.name));
        if (twin) item.notes.push(`Υπάρχει ήδη rule με το ίδιο όνομα χωρίς myClaim ID (#${twin.id}). Για να ενημερωθεί εκείνο, βάλε του πρώτα myClaim ID ${rule.myclaimId}.`);
        continue;
      }
      item.existing = { id: old.id, version: v?.version ?? 0, archived: Boolean(old.archivedAt) };
      item.newVersion = !v || !sameContent(v, item.content);
      const renamed = old.name !== rule.name;
      const details = stable(oldExtra.myclaim) !== stable(rule.extra);
      item.newMeta = renamed || details;
      const mine = links.filter((l) => l.ruleId === old.id);
      item.newLink = !mine.some((l) => l.customerId === customer.id);
      if (item.newVersion) item.changes.push(`Νέα έκδοση v${item.existing.version + 1}`);
      if (renamed) item.changes.push(`Όνομα: ${old.name} → ${rule.name}`);
      if (details) item.changes.push('Στοιχεία myClaim (ενεργό, κατηγορίες, επιλογές)');
      if (item.newLink) item.changes.push('Σύνδεση με τον πελάτη');
      if (old.archivedAt) item.changes.push('Επαναφορά: είναι αρχειοθετημένο (διαγραμμένο) στο portal');
      item.status = item.changes.length ? 'changed' : 'same';
      const others = mine.filter((l) => l.customerId !== customer.id).map((l) => l.name);
      if (others.length && item.changes.length) item.notes.push(`Το χρησιμοποιούν και: ${others.join(', ')}`);
      if (item.newVersion && v?.source === 'manual') item.notes.push(`Η v${v.version} γράφτηκε στο portal· θα μείνει στο ιστορικό.`);
    }
    const importable = new Map(items.filter((i) => i.status === 'new').map((i) => [i.rule.myclaimId, i.rule.name]));
    // «5521:12,100:new» -> σε ποιο workflow του πελάτη πάει κάθε workflow του myClaim
    const targets: WorkflowTargets = new Map((dto.workflowTargets ?? '').split(',').filter(Boolean).map((t) => {
      const [id, to] = t.split(':');
      return [id, to === 'new' ? 'new' : Number(to)] as const;
    }));
    // χωρίς επιλογή (πρώτη προεπισκόπηση) = όλα
    const selected = dto.selectedWorkflows === undefined ? null : new Set(dto.selectedWorkflows.split(',').filter(Boolean));
    const { items: workflowItems, steps, choices } = await planWorkflows(db, file.workflows, customer.id, targets, selected, file.env);
    const rulesetItems = await planRulesets(db, file.rulesets, customer.id, importable, steps, file.env);
    const token = createHash('sha256').update(stable([file.env, customer.id, items, workflowItems, rulesetItems])).digest('hex');
    return { items, rulesetItems, workflowItems, choices, token, customer };
  }
}

/** «Apply Rule» προς rule του portal = κάρτα με link· αλλιώς κείμενο με το όνομα, για να μην εμφανίζεται «δεν έχει επιλεγεί rule». */
function withTarget(a: RuleAction, ref: string | undefined, portalIds: Map<string, number>): RuleAction {
  if (!ref) return a;
  const id = portalIds.get(ref);
  if (id) return { ...a, targetRuleId: id };
  const { targetRuleName, ...rest } = a;
  return { ...rest, layout: 'text', content: `«${targetRuleName}» (myClaim rule ${ref}) — δεν υπάρχει ακόμη στο portal` };
}

/** Στην εφαρμογή: τα «Apply Rule» προς rules που μόλις μπήκαν γίνονται link. Αν δεν αλλάζει τίποτα, επιστρέφει το ίδιο αντικείμενο. */
function linkNewRules(i: PlanItem, created: Map<string, number>, fileRules: MappedRule[]): VersionContent {
  const content = i.content!;
  if (!content.actions?.some((a) => created.has(i.rule.ruleRefs[a.id] ?? ''))) return content;
  return {
    ...content,
    actions: content.actions.map((a) => {
      const id = created.get(i.rule.ruleRefs[a.id] ?? '');
      if (!id) return a;
      const { content: _text, ...rest } = a;
      const name = fileRules.find((r) => r.myclaimId === i.rule.ruleRefs[a.id])!.name;
      return { ...rest, layout: 'rule_ref', targetRuleId: id, targetRuleName: name };
    }),
  };
}

