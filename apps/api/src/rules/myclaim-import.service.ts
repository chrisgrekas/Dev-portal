import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash } from 'crypto';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { customers, ruleCustomers, rules, rulesets, ruleVersions } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { MappedRule, parseMyclaimFile } from './myclaim-map';
import { applyRuleset, planRulesets } from './myclaim-rulesets';
import type { ApplyMyclaimDto } from './myclaim-import.dto';
import { RulesService, sameContent, stable, VersionContent } from './rules.service';

type Reader = Pick<DB, 'select' | 'selectDistinctOn'>;
type Extra = Record<string, unknown>;

interface PlanItem {
  rule: MappedRule;
  status: 'new' | 'changed' | 'same' | 'error';
  existing: { id: number; version: number } | null;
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
 * Εισαγωγή rules και rulesets ενός πελάτη από το αρχείο του σελιδοδείκτη (βλ. apps/web/src/lib/myclaimExport.ts).
 * Ταίριασμα με το myclaimId. Δεν σβήνει ποτέ τίποτα: ό,τι λείπει από το αρχείο μένει όπως είναι.
 */
@Injectable()
export class MyclaimImportService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService, private rulesSvc: RulesService) {}

  /** Τι θα άλλαζε. Δεν γράφει τίποτα. */
  async preview(buffer: Buffer, customerNumber: string) {
    const file = parseMyclaimFile(buffer);
    const { items, rulesetItems, token } = await this.plan(this.db, file, customerNumber);
    return {
      token,
      exportedAt: file.exportedAt,
      warnings: file.warnings,
      items: items.map((i) => ({
        myclaimId: i.rule.myclaimId, name: i.rule.name, active: i.rule.active, status: i.status, ruleId: i.existing?.id ?? null,
        actionCount: i.rule.actions.length, changes: i.changes, notes: i.notes,
      })),
      rulesets: rulesetItems.map((i) => ({
        myclaimId: i.ruleset.myclaimId, name: i.ruleset.name, active: i.ruleset.active, status: i.status, rulesetId: i.existing?.id ?? null,
        ruleCount: i.ruleset.ruleIds.length, needs: i.needs, changes: i.changes, notes: i.notes,
      })),
    };
  }

  /** Όλα σε ένα transaction: ή περνούν όλα τα επιλεγμένα ή κανένα. */
  async apply(buffer: Buffer, dto: ApplyMyclaimDto, author: string) {
    const file = parseMyclaimFile(buffer);
    const ids = (s?: string) => new Set((s ?? '').split(',').filter(Boolean));
    const selected = ids(dto.selected);
    const selectedRulesets = ids(dto.selectedRulesets);
    if (!selected.size && !selectedRulesets.size) throw new BadRequestException('Invalid selection');
    const { reason } = dto;
    return this.db.transaction(async (tx) => {
      // μία εισαγωγή τη φορά· τα υπάρχοντα rules κλειδώνουν ώστε να μην μπει άλλη έκδοση στο μεταξύ
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('myclaim-import'))`);
      for (const [table, list] of [[rules, file.rules], [rulesets, file.rulesets]] as const) {
        if (list.length) await tx.select({ id: table.id }).from(table).where(inArray(table.myclaimId, list.map((r) => r.myclaimId))).orderBy(table.id).for('update');
      }

      const { items, rulesetItems, token, customer } = await this.plan(tx, file, dto.customerNumber);
      if (token !== dto.token) throw new ConflictException('Rules changed since the preview');
      const todo = items.filter((i) => selected.has(i.rule.myclaimId));
      if (todo.length !== selected.size || todo.some((i) => i.status === 'same' || i.status === 'error')) {
        throw new BadRequestException('Invalid selection');
      }
      const rulesetsTodo = rulesetItems.filter((i) => selectedRulesets.has(i.ruleset.myclaimId));
      if (rulesetsTodo.length !== selectedRulesets.size || rulesetsTodo.some((i) => i.status === 'same' || i.status === 'error')) {
        throw new BadRequestException('Invalid selection');
      }
      // κανένα ruleset δεν περνά μισό: όσα νέα rules χρειάζεται πρέπει να μπουν μαζί του
      const without = rulesetsTodo.find((i) => i.needs.some((r) => !selected.has(r)));
      if (without) throw new BadRequestException(`Το ruleset «${without.ruleset.name}» χρειάζεται rules που δεν έχουν επιλεγεί.`);

      const result = { created: 0, updated: 0 };
      for (const i of todo) {
        const log = (entityId: number, action: string) => this.changes.log({ entityType: 'Rule', entityId, action, reason, author }, tx);
        const version = { ...i.content!, reason, author, source: 'sync' as const };
        if (!i.existing) {
          const [r] = await tx.insert(rules)
            .values({ name: i.rule.name, myclaimId: i.rule.myclaimId, source: 'sync', extra: i.extra }).returning({ id: rules.id });
          await tx.insert(ruleCustomers).values({ ruleId: r.id, customerId: customer.id });
          await tx.insert(ruleVersions).values({ ruleId: r.id, version: 1, ...version });
          await log(r.id, 'create');
          result.created++;
          continue;
        }
        const { id } = i.existing;
        await tx.update(rules).set({ name: i.rule.name, source: 'sync', extra: i.extra, updatedAt: new Date() }).where(eq(rules.id, id));
        if (i.newLink) await tx.insert(ruleCustomers).values({ ruleId: id, customerId: customer.id });
        if (i.newMeta || i.newLink) await log(id, 'update');
        if (i.newVersion) {
          await tx.insert(ruleVersions).values({ ruleId: id, version: i.existing.version + 1, ...version });
          await log(id, `version ${i.existing.version + 1}`);
        }
        result.updated++;
      }
      for (const i of rulesetsTodo) {
        const id = await applyRuleset(tx, i, customer.id);
        await this.changes.log({ entityType: 'Ruleset', entityId: id, action: i.existing ? 'update' : 'create', reason, author }, tx);
        result[i.existing ? 'updated' : 'created']++;
      }
      return result;
    });
  }

  private async plan(db: Reader, file: ReturnType<typeof parseMyclaimFile>, customerNumber: string) {
    const [customer] = await db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, customerNumber));
    if (!customer) throw new NotFoundException(`Customer ${customerNumber} not found`);
    // ο αριθμός γράφεται στο αρχείο την ώρα της εξαγωγής: πιάνει το λάθος αρχείο σε λάθος πελάτη
    if (file.customerNumber !== customerNumber) {
      throw new BadRequestException(`Το αρχείο είναι για τον πελάτη ${file.customerNumber || '(χωρίς αριθμό)'}, όχι για τον ${customerNumber}.`);
    }
    const ids = file.rules.map((r) => r.myclaimId);
    const found = ids.length ? await db.select().from(rules).where(inArray(rules.myclaimId, ids)) : [];
    const foundIds = found.map((r) => r.id);
    const latest = foundIds.length
      ? await db.selectDistinctOn([ruleVersions.ruleId]).from(ruleVersions).where(inArray(ruleVersions.ruleId, foundIds))
        .orderBy(ruleVersions.ruleId, desc(ruleVersions.version))
      : [];
    const links = foundIds.length
      ? await db.select({ ruleId: ruleCustomers.ruleId, customerId: customers.id, name: customers.name }).from(ruleCustomers)
        .innerJoin(customers, eq(customers.id, ruleCustomers.customerId)).where(inArray(ruleCustomers.ruleId, foundIds)).orderBy(customers.id)
      : [];
    // rules του πελάτη που γράφτηκαν με το χέρι χωρίς myClaim ID: πιθανά διπλά
    const manual = await db.select({ id: rules.id, name: rules.name }).from(rules)
      .innerJoin(ruleCustomers, and(eq(ruleCustomers.ruleId, rules.id), eq(ruleCustomers.customerId, customer.id)))
      .where(isNull(rules.myclaimId)).orderBy(rules.id);
    const key = (s: string) => s.trim().toLocaleLowerCase('el');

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
      // οι περιγραφές γράφονται στο portal και δεν υπάρχουν στο myClaim: μένουν στην ίδια ενέργεια. Ίδια και ο ελεύθερος κώδικας.
      const descriptions = new Map((v?.actions ?? []).map((a) => [a.id, a.description]));
      item.content = await this.rulesSvc.normalize({
        code: v?.code, triggerCondition: rule.triggerCondition,
        actions: rule.actions.map((a) => ({ ...a, description: descriptions.get(a.id) })),
      });
      if (!old) {
        const twin = manual.find((m) => key(m.name) === key(rule.name));
        if (twin) item.notes.push(`Υπάρχει ήδη rule με το ίδιο όνομα χωρίς myClaim ID (#${twin.id}). Για να ενημερωθεί εκείνο, βάλε του πρώτα myClaim ID ${rule.myclaimId}.`);
        continue;
      }
      item.existing = { id: old.id, version: v?.version ?? 0 };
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
      item.status = item.changes.length ? 'changed' : 'same';
      const others = mine.filter((l) => l.customerId !== customer.id).map((l) => l.name);
      if (others.length && item.changes.length) item.notes.push(`Το χρησιμοποιούν και: ${others.join(', ')}`);
      if (item.newVersion && v?.source === 'manual') item.notes.push(`Η v${v.version} γράφτηκε στο portal· θα μείνει στο ιστορικό.`);
    }
    const importable = new Map(items.filter((i) => i.status === 'new').map((i) => [i.rule.myclaimId, i.rule.name]));
    const rulesetItems = await planRulesets(db, file.rulesets, customer.id, importable);
    const token = createHash('sha256').update(stable([customer.id, items, rulesetItems])).digest('hex');
    return { items, rulesetItems, token, customer };
  }
}
