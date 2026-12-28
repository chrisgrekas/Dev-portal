import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, exists, ilike, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { RuleAction, RuleBranch, ruleCustomers, ruleEnvironments, rules, ruleVersions } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { ListQuery, offset } from '../common/pagination';
import { setLinks } from '../common/links';
import { CreateRuleDto, CreateVersionDto, UpdateRuleDto } from './rules.dto';

// Σταθερή σειρά πεδίων για κάθε ενέργεια — ό,τι είναι κενό παραλείπεται.
// με αυτη την σειρα αποθηκευονται τα πεδια καθε ενεργειας στην βαση
// αν προσθεσεις καινουργιο πεδιο στο RuleAction ΠΡΕΠΕΙ να το βαλεις και εδω αλιως χανεται
const ACTION_KEYS = [
  'id', 'branch', 'typeName', 'layout', 'description', 'title', 'method', 'url', 'headers', 'request', 'response',
  'content', 'targetRuleId', 'targetRuleName', 'statusName', 'conditionNote',
] as const;

export type VersionContent = { code: string; triggerCondition: string | null; actions: RuleAction[] | null };

/** JSON με ταξινομημένα κλειδιά: το jsonb της Postgres δεν κρατά τη σειρά των κλειδιών. */
// παραδειγμα: {b:1, a:2} και {a:2, b:1} δινουν το ιδιο string, ετσι μπορουμε να τα συγκρινουμε
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * Μορφή αποθήκευσης των κλάδων: πρώτα τα pass, μετά τα fail (η σειρά μέσα σε κάθε κλάδο μένει ίδια),
 * και branch γράφεται μόνο στα fail. Οι παλιές εκδόσεις (χωρίς branch) είναι ήδη σε αυτή τη μορφή.
 */
function storedBranches<T extends { branch?: RuleBranch }>(actions: T[]): T[] {
  const strip = (a: T): T => {
    const { branch, ...rest } = a;
    return (branch === 'fail' ? { ...rest, branch } : rest) as T;
  };
  return [...actions.filter((a) => a.branch !== 'fail'), ...actions.filter((a) => a.branch === 'fail')].map(strip);
}

/** Για όσους διαβάζουν το API: κάθε ενέργεια με ρητό branch (οι παλιές -> 'pass'). */
const branchOf = (a: { branch?: RuleBranch }): RuleBranch => a.branch ?? 'pass';
export function withBranches<T extends { actions: RuleAction[] | null }>(v: T): T {
  return v.actions ? { ...v, actions: v.actions.map((a) => ({ ...a, branch: branchOf(a) })) } : v;
}

// ελεγχει αν δυο εκδοσεις ειναι ακριβως ιδιες (για να μην φτιαχνουμε αδικα καινουργια εκδοση)
export const sameContent = (a: VersionContent, b: VersionContent) =>
  a.code === b.code && (a.triggerCondition ?? null) === (b.triggerCondition ?? null) && stable(a.actions ?? null) === stable(b.actions ?? null);

@Injectable()
export class RulesService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  async list(q: ListQuery) {
    // χτιζουμε το where κομματι κομματι, οτι φιλτρο δεν δοθηκε ειναι undefined και το and() το αγνοει
    const where = and(
      q.search ? or(ilike(rules.name, `%${q.search}%`), ilike(rules.description, `%${q.search}%`)) : undefined,
      // exists = υπαρχει τουλαχιστον μια γραμμη στον ruleCustomers για αυτο το rule και αυτον τον πελατη
      q.customerId
        ? exists(this.db.select().from(ruleCustomers).where(and(eq(ruleCustomers.ruleId, rules.id), eq(ruleCustomers.customerId, q.customerId))))
        : undefined,
      // τα rules ενός από αυτούς τους πελάτες (π.χ. στην επιλογή rules ενός ruleset)
      q.customerIds?.length
        ? exists(this.db.select().from(ruleCustomers).where(and(eq(ruleCustomers.ruleId, rules.id), inArray(ruleCustomers.customerId, q.customerIds))))
        : undefined,
      q.environmentId
        ? exists(this.db.select().from(ruleEnvironments).where(and(eq(ruleEnvironments.ruleId, rules.id), eq(ruleEnvironments.environmentId, q.environmentId))))
        : undefined,
      // notExists = το rule δεν εχει κανεναν πελατη
      q.withoutCustomer ? notExists(this.db.select().from(ruleCustomers).where(eq(ruleCustomers.ruleId, rules.id))) : undefined,
      // τα αρχειοθετημένα («σβησμένα») μόνο όταν ζητηθούν
      q.archived ? isNotNull(rules.archivedAt) : isNull(rules.archivedAt),
    );
    const items = await this.db
      .select({
        id: rules.id, name: rules.name, description: rules.description, myclaimId: rules.myclaimId,
        source: rules.source, updatedAt: rules.updatedAt, archivedAt: rules.archivedAt,
        // subquery που βρισκει την μεγαλυτερη εκδοση για καθε rule
        currentVersion: sql<number>`(select max(${ruleVersions.version}) from ${ruleVersions} where ${ruleVersions.ruleId} = ${rules.id})`,
        environmentIds: sql<number[]>`coalesce((select array_agg(${ruleEnvironments.environmentId} order by ${ruleEnvironments.environmentId}) from ${ruleEnvironments} where ${ruleEnvironments.ruleId} = ${rules.id}), '{}')`,
      })
      .from(rules).where(where).orderBy(rules.name).limit(q.pageSize).offset(offset(q));
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(rules).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }

  async get(id: number) {
    // το db.query με with: φερνει και τα σχετικα δεδομενα με μια φορα (για αυτο χρειαζονται τα relations στο schema)
    const rule = await this.db.query.rules.findFirst({
      where: eq(rules.id, id),
      with: {
        customers: { with: { customer: true } },
        environments: { with: { environment: true } },
        rulesets: { with: { ruleset: { columns: { id: true, name: true, archivedAt: true } } } },
      },
    });
    if (!rule) throw new NotFoundException(`Rule ${id} not found`);
    // η τρεχουσα εκδοση ειναι αυτη με το μεγαλυτερο νουμερο
    const [current] = await this.db.select().from(ruleVersions)
      .where(eq(ruleVersions.ruleId, id)).orderBy(desc(ruleVersions.version)).limit(1);
    return {
      // τα customers ερχονται σαν [{customer: {...}}] απο τον ενδιαμεσο πινακα, οποτε τα ισιωνουμε σε [{...}]
      ...rule,
      customers: rule.customers.map((c) => c.customer),
      environments: rule.environments.map((e) => e.environment),
      // τα αρχειοθετημένα rulesets δεν φαίνονται (η σύνδεση μένει για την επαναφορά)
      rulesets: rule.rulesets.map((r) => r.ruleset).filter((r) => !r.archivedAt).map(({ id, name }) => ({ id, name })),
      currentVersion: current ? withBranches(current) : null,
      ...(await this.chain(id, current?.actions ?? null)),
    };
  }

  /**
   * Αλυσίδα εκτέλεσης από τα «Apply Rule» (layout rule_ref) — πάντα με βάση τη ΝΕΟΤΕΡΗ έκδοση:
   *  - calls:    ποια rules καλεί αυτό (μοναδικά, με τη σειρά των ενεργειών)
   *  - calledBy: ποια rules το καλούν στη δική τους τρέχουσα έκδοση
   * Χωρίς self-reference· τα ονόματα έρχονται από τον πίνακα rules (όχι από το αποθηκευμένο targetRuleName).
   * Μετράνε και οι δύο κλάδοι· το branches λέει από ποιον (π.χ. ['fail'] = καλείται μόνο όταν ΔΕΝ καλύπτονται τα κριτήρια).
   */
  private async chain(id: number, actions: RuleAction[] | null) {
    // ids των rules που καλει αυτο (χωρις διπλα και χωρις τον εαυτο του), με τη σειρα των ενεργειων και τους κλαδους τους
    const targets = new Map<number, Set<RuleBranch>>();
    for (const a of actions ?? []) {
      if (a.layout !== 'rule_ref' || typeof a.targetRuleId !== 'number' || a.targetRuleId === id) continue;
      (targets.get(a.targetRuleId) ?? targets.set(a.targetRuleId, new Set()).get(a.targetRuleId)!).add(branchOf(a));
    }
    const targetIds = [...targets.keys()];
    const names = targetIds.length
      ? new Map((await this.db.select({ id: rules.id, name: rules.name }).from(rules).where(inArray(rules.id, targetIds))).map((r) => [r.id, r.name]))
      : new Map<number, string>();
    const sortBranches = (b: Iterable<string>) => [...b].sort().reverse() as RuleBranch[]; // pass πριν το fail
    const calls = targetIds.filter((t) => names.has(t)).map((t) => ({ id: t, name: names.get(t)!, branches: sortBranches(targets.get(t)!) }));

    // εδω γραψαμε SQL με το χερι γιατι με το drizzle δεν βγαινε το jsonb_array_elements
    // το join lateral παιρνει για καθε rule μονο την τελευταια εκδοση του
    // μετα κοιταμε αν καποια ενεργεια της ειναι Apply Rule προς το δικο μας id
    // το ${id} ειναι ασφαλες, το drizzle το κανει parameter
    // (χωρις branch = pass, οπως παντα)
    const res = await this.db.execute<{ id: number; name: string; branches: string[] }>(sql`
      select r.id, r.name, array_agg(distinct coalesce(a->>'branch', 'pass')) as branches
      from ${rules} r
      join lateral (
        select v.actions from ${ruleVersions} v where v.rule_id = r.id order by v.version desc limit 1
      ) latest on true
      cross join lateral jsonb_array_elements(coalesce(latest.actions, '[]'::jsonb)) a
      where r.id <> ${id} and r.archived_at is null
        and a->>'layout' = 'rule_ref' and a->>'targetRuleId' = ${String(id)}
      group by r.id, r.name
      order by r.name`);
    // το Number() χρειαζεται γιατι απο το execute τα νουμερα μπορει να ερθουν σαν string
    const calledBy = res.rows.map((r) => ({ id: Number(r.id), name: r.name, branches: sortBranches(r.branches) }));
    return { calls, calledBy };
  }

  /**
   * Κανονικοποιεί το περιεχόμενο μιας έκδοσης: κενά → null, ενέργειες σε σταθερή μορφή,
   * και το όνομα του rule στα «Apply Rule» από τη βάση (όχι από τον client).
   */
  async normalize(dto: { code?: string; triggerCondition?: string; actions?: Partial<RuleAction>[] }): Promise<VersionContent> {
    // αν δεν εχει κωδικα βαζουμε κενο string γιατι η στηλη ειναι notNull
    const code = dto.code ?? '';
    const triggerCondition = dto.triggerCondition?.trim() || null;
    if (!dto.actions?.length) return { code, triggerCondition, actions: null };

    // καθε ενεργεια πρεπει να εχει μοναδικο id, αλιως το diff στο frontend μπερδευεται
    const ids = dto.actions.map((a) => a.id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Duplicate action id');
    // χωρις τυπο επιτρεπεται μονο σκετη περιγραφη
    for (const a of dto.actions) {
      if (a.typeName?.trim()) continue;
      if (!a.description?.trim()) throw new BadRequestException('Action needs a typeName or a description');
      if (a.layout !== 'text') throw new BadRequestException('Action without typeName must have layout "text"');
    }
    const targetIds = [...new Set(dto.actions.map((a) => a.targetRuleId).filter((x): x is number => typeof x === 'number'))];
    const names = new Map<number, string>();
    if (targetIds.length) {
      // ελεγχουμε οτι τα rules που καλουνται υπαρχουν πραγματικα
      const found = await this.db.select({ id: rules.id, name: rules.name }).from(rules).where(inArray(rules.id, targetIds));
      found.forEach((r) => names.set(r.id, r.name));
      if (found.length !== targetIds.length) throw new BadRequestException('Unknown targetRuleId');
    }

    const actions = dto.actions.map((a) => {
      const src: Record<string, unknown> = { ...a, typeName: a.typeName?.trim() };
      // το ονομα το παιρνουμε απο την βαση και οχι απο αυτο που εστειλε ο client (μπορει να ειναι παλιο)
      src.targetRuleName = a.targetRuleId ? names.get(a.targetRuleId) : undefined;
      const out: Record<string, unknown> = {};
      for (const k of ACTION_KEYS) {
        const v = src[k];
        // πεταμε τα αδεια πεδια για να μην γεμιζει η βαση με κενα strings
        if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) continue;
        out[k] = v;
      }
      return out as unknown as RuleAction;
    });
    return { code, triggerCondition, actions: storedBranches(actions) };
  }

  async create(dto: CreateRuleDto, author: string) {
    const content = await this.normalize(dto);
    // ολα μεσα σε transaction: αν σκασει κατι στην μεση δεν μενει μισο rule χωρις εκδοση
    const id = await this.db.transaction(async (tx) => {
      const [rule] = await tx.insert(rules)
        .values({ name: dto.name, description: dto.description, myclaimId: dto.myclaimId, extra: dto.extra })
        .returning();
      await setLinks(tx, ruleCustomers, ruleCustomers.ruleId, rule.id, 'customerId', 'ruleId', dto.customerIds);
      await setLinks(tx, ruleEnvironments, ruleEnvironments.ruleId, rule.id, 'environmentId', 'ruleId', dto.environmentIds);
      const reason = dto.reason || 'Αρχική καταχώρηση';
      // η πρωτη εκδοση ειναι παντα η 1
      await tx.insert(ruleVersions).values({ ruleId: rule.id, version: 1, ...content, reason, author });
      await this.changes.log({ entityType: 'Rule', entityId: rule.id, action: 'create', reason, author }, tx);
      return rule.id;
    });
    // το get το κανουμε εξω απο το transaction για να δει τα δεδομενα αφου εγινε commit
    return this.get(id);
  }

  /**
   * Αντιγραφή: νέο rule με νέο όνομα, ίδια περιγραφή, πελάτες, περιβάλλοντα και ως έκδοση 1 το περιεχόμενο
   * της τρέχουσας έκδοσης (κώδικας, trigger, actions). Το myclaimId ΔΕΝ αντιγράφεται (είναι μοναδικό).
   */
  async copy(id: number, name: string, author: string) {
    const src = await this.get(id);
    const v = src.currentVersion;
    const reason = `Αντιγραφή από «${src.name}» (#${src.id}${v ? `, v${v.version}` : ''})`;
    const newId = await this.db.transaction(async (tx) => {
      const [rule] = await tx.insert(rules)
        .values({ name: name.trim(), description: src.description, extra: src.extra ?? undefined })
        .returning();
      await setLinks(tx, ruleCustomers, ruleCustomers.ruleId, rule.id, 'customerId', 'ruleId', src.customers.map((c) => c.id));
      await setLinks(tx, ruleEnvironments, ruleEnvironments.ruleId, rule.id, 'environmentId', 'ruleId', src.environments.map((e) => e.id));
      await tx.insert(ruleVersions).values({
        // το get επιστρεφει ρητο branch: 'pass' — ξαναγινεται μορφη αποθηκευσης
        ruleId: rule.id, version: 1, code: v?.code ?? '', triggerCondition: v?.triggerCondition ?? null,
        actions: v?.actions ? storedBranches(v.actions) : null, reason, author,
      });
      await this.changes.log({ entityType: 'Rule', entityId: rule.id, action: 'create', reason, author }, tx);
      return rule.id;
    });
    return this.get(newId);
  }

  async update(id: number, dto: UpdateRuleDto, author: string) {
    await this.db.transaction(async (tx) => {
      // βγαζουμε εξω οτι δεν ειναι στηλη του πινακα rules, τα υπολοιπα (name, description...) πανε στο set
      const { reason, customerIds, environmentIds, ...fields } = dto;
      const res = await tx.update(rules).set({ ...fields, updatedAt: new Date() }).where(eq(rules.id, id)).returning({ id: rules.id });
      // αν το returning ειναι αδειο σημαινει οτι δεν υπαρχει rule με αυτο το id
      if (!res.length) throw new NotFoundException(`Rule ${id} not found`);
      await setLinks(tx, ruleCustomers, ruleCustomers.ruleId, id, 'customerId', 'ruleId', customerIds);
      await setLinks(tx, ruleEnvironments, ruleEnvironments.ruleId, id, 'environmentId', 'ruleId', environmentIds);
      await this.changes.log({ entityType: 'Rule', entityId: id, action: 'update', reason, author }, tx);
    });
    return this.get(id);
  }

  async versions(id: number) {
    await this.ensureExists(id);
    const rows = await this.db.select().from(ruleVersions).where(eq(ruleVersions.ruleId, id)).orderBy(desc(ruleVersions.version));
    return rows.map(withBranches);
  }

  async version(id: number, version: number) {
    const [v] = await this.db.select().from(ruleVersions)
      .where(and(eq(ruleVersions.ruleId, id), eq(ruleVersions.version, version)));
    if (!v) throw new NotFoundException(`Rule ${id} version ${version} not found`);
    return withBranches(v);
  }

  /**
   * Η κύρια λειτουργία: νέα έκδοση κώδικα. Ποτέ δεν αλλάζει παλιές εκδόσεις.
   * Κλειδώνει τη γραμμή του rule ώστε δύο ταυτόχρονες αποθηκεύσεις να μη πάρουν τον ίδιο αριθμό.
   */
  async addVersion(id: number, dto: CreateVersionDto, author: string, source: 'manual' | 'sync' = 'manual') {
    const content = await this.normalize(dto);
    return this.db.transaction(async (tx) => {
      // for update = κλειδωνει την γραμμη μεχρι να τελειωσει το transaction
      // αν πατησουν δυο ατομα αποθηκευση ταυτοχρονα ο δευτερος περιμενει και παιρνει σωστο νουμερο
      const locked = await tx.execute(sql`select id from rules where id = ${id} for update`);
      if (!locked.rows.length) throw new NotFoundException(`Rule ${id} not found`);
      const [latest] = await tx.select().from(ruleVersions)
        .where(eq(ruleVersions.ruleId, id)).orderBy(desc(ruleVersions.version)).limit(1);
      // Ίδια έκδοση = ίδιος κώδικας ΚΑΙ ίδιο trigger ΚΑΙ ίδιες ενέργειες.
      if (latest && sameContent(latest, content)) throw new ConflictException('Code is identical to the current version');
      const [v] = await tx.insert(ruleVersions)
        .values({ ruleId: id, version: (latest?.version ?? 0) + 1, ...content, reason: dto.reason, author, source })
        .returning();
      // ενημερωνουμε και το updatedAt του rule για να φαινεται πρωτο στις προσφατες αλλαγες
      await tx.update(rules).set({ updatedAt: new Date() }).where(eq(rules.id, id));
      await this.changes.log({ entityType: 'Rule', entityId: id, action: `version ${v.version}`, reason: dto.reason, author }, tx);
      return withBranches(v);
    });
  }

  /**
   * Αρχειοθέτηση («διαγραφή») και επαναφορά. Οι εκδόσεις δεν σβήνονται ποτέ: το rule απλώς κρύβεται
   * από λίστες, αναζήτηση, πελάτες, rulesets και workflows, και οι συνδέσεις του μένουν για την επαναφορά.
   */
  async setArchived(id: number, archived: boolean, reason: string, author: string) {
    await this.db.transaction(async (tx) => {
      const [r] = await tx.select({ archivedAt: rules.archivedAt }).from(rules).where(eq(rules.id, id)).for('update');
      if (!r) throw new NotFoundException(`Rule ${id} not found`);
      if (Boolean(r.archivedAt) === archived) throw new ConflictException(archived ? 'Rule is already archived' : 'Rule is not archived');
      await tx.update(rules).set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() }).where(eq(rules.id, id));
      await this.changes.log({ entityType: 'Rule', entityId: id, action: archived ? 'archive' : 'restore', reason: reason.trim(), author }, tx);
    });
    return this.get(id);
  }

  private async ensureExists(id: number) {
    const [r] = await this.db.select({ id: rules.id }).from(rules).where(eq(rules.id, id));
    if (!r) throw new NotFoundException(`Rule ${id} not found`);
  }
}
