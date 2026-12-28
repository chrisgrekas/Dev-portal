// εδω ειναι ολα μαζι (dto, service, controller, module) σε ενα αρχειο γιατι ειναι μικρο
// αν μεγαλωσει να το σπασουμε σε αρχεια οπως τα rules
import { Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { and, asc, eq, exists, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { rules, rulesetCustomers, rulesetRules, rulesets, rulesetSteps, workflowCustomers, workflows, workflowSteps } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { ListQuery, offset } from '../common/pagination';
import { setLinks } from '../common/links';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';
import { CopyDto } from '../rules/rules.dto';
import { ReasonDto } from '../common/reason.dto';

/** Κενό ή μόνο κενά → null. */
// π.χ. '   ' γινεται null, 'abc' μενει 'abc', και αν δεν σταλθηκε καθολου μενει undefined (δεν το αγγιζουμε)
const blankToNull = (v?: string) => (v === undefined ? undefined : v.trim() || null);

// Τα πεδία της φόρμας «Set of rules» του myClaim — ίδια στο create και στο update.
// Όλα ελεύθερο κείμενο όπως γράφονται στο myClaim (κενό → null).
const text = (description: string) => (target: object, key: string) => {
  ApiPropertyOptional({ description })(target, key);
  IsOptional()(target, key);
  IsString()(target, key);
  MaxLength(MAX.short)(target, key);
};
class RulesetSettingsDto {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Περιβάλλον (null = δεν έχει οριστεί, φαίνεται παντού)' })
  @IsOptional() @IsInt() environmentId?: number | null;
  @text('ID του ruleset μέσα στο myClaim (μοναδικό ανά περιβάλλον)') myclaimId?: string;
  @text('Network, π.χ. «DAT Hellas»') network?: string;
  @text('Trigger, π.χ. «triggered by an event»') triggerType?: string;
  @text('Moment, π.χ. «before the action»') moment?: string;
  @text('Valid for, π.χ. «me»') validFor?: string;
  @text('Rule set library, π.χ. «Basic»') library?: string;
  @text('Workflows, π.χ. «Apply to all workflows»') workflows?: string;
  @text('Triggering roles, π.χ. «All available roles»') triggeringRoles?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() clearTrafficLight?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() relevantForInvoicing?: boolean;
  @ApiPropertyOptional({ description: 'Το status / event τρέχει αυτόματα' }) @IsOptional() @IsBoolean() automatic?: boolean;
  @ApiPropertyOptional({ description: 'Apply the set of rules only if the order has a valid status' })
  @IsOptional() @IsBoolean() applyOnlyOnValidStatus?: boolean;
}

/** Τα settings όπως μπαίνουν στη βάση: μόνο όσα στάλθηκαν, κενά κείμενα → null. */
const settingsValues = (d: RulesetSettingsDto) => {
  const v = {
    environmentId: d.environmentId,
    myclaimId: blankToNull(d.myclaimId), network: blankToNull(d.network), triggerType: blankToNull(d.triggerType), moment: blankToNull(d.moment),
    validFor: blankToNull(d.validFor), library: blankToNull(d.library), workflows: blankToNull(d.workflows),
    triggeringRoles: blankToNull(d.triggeringRoles),
    clearTrafficLight: d.clearTrafficLight, relevantForInvoicing: d.relevantForInvoicing, automatic: d.automatic,
    applyOnlyOnValidStatus: d.applyOnlyOnValidStatus,
  };
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as Partial<typeof v>;
};

/** Διπλό myClaim ID -> 409 αντί για γενικό 500. */
const duplicateMyclaimId = (e: any): never => {
  const pg = e?.cause ?? e;
  if (pg?.code === '23505' && String(pg.constraint).includes('myclaim')) throw new ConflictException('myClaim ID already exists');
  throw e;
};

// ενα ruleset μπορει να τρεχει σε βηματα workflow Η απευθειας σε πελατες (η και στα δυο)
class CreateRulesetDto extends RulesetSettingsDto {
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional({ description: 'Event που το κάνει trigger (ελεύθερο κείμενο) — π.χ. «onUpload»' })
  @IsOptional() @IsString() @MaxLength(MAX.text) trigger?: string;
  @ApiPropertyOptional({ type: [Number], description: 'Πελάτες που έχουν το ruleset απευθείας' })
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional({ type: [Number], description: 'Workflow statuses (βήματα) όπου τρέχει — σύνδεση με το workflow' })
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) stepIds?: number[];
  @ApiPropertyOptional({ type: [Number], description: 'Rules με τη σειρά εκτέλεσης' })
  // η σειρα στον πινακα ειναι και η σειρα εκτελεσης! το πρωτο τρεχει πρωτο
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) ruleIds?: number[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) reason?: string;
}
class UpdateRulesetDto extends RulesetSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) trigger?: string;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) stepIds?: number[];
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) ruleIds?: number[];
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

@Injectable()
export class RulesetsService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  async list(q: ListQuery) {
    const where = and(
      q.search ? or(ilike(rulesets.name, `%${q.search}%`), ilike(rulesets.description, `%${q.search}%`)) : undefined,
      // «Χωρίς πελάτη»: δεν ανήκει απευθείας σε πελάτη και δεν τρέχει σε βήμα workflow που ανήκει σε πελάτη
      // (είτε μέσω workflow_customers είτε επειδή είναι workflow αιτήματος πελάτη).
      // εδω γραψαμε raw sql γιατι ηταν πολυ μπερδεμενο με τον query builder
      // ειναι τρια not exists: 1) βημα σε workflow πελατη 2) βημα σε workflow αιτηματος 3) απευθειας πελατης
      q.withoutCustomer
        ? sql`not exists (
            select 1 from ${rulesetSteps}
            join ${workflowSteps} on ${workflowSteps.id} = ${rulesetSteps.stepId}
            join ${workflowCustomers} on ${workflowCustomers.workflowId} = ${workflowSteps.workflowId}
            where ${rulesetSteps.rulesetId} = ${rulesets.id})
          and not exists (
            select 1 from ${rulesetSteps}
            join ${workflowSteps} on ${workflowSteps.id} = ${rulesetSteps.stepId}
            join ${workflows} on ${workflows.id} = ${workflowSteps.workflowId}
            where ${rulesetSteps.rulesetId} = ${rulesets.id} and ${workflows.requestId} is not null)
          and not exists (select 1 from ${rulesetCustomers} where ${rulesetCustomers.rulesetId} = ${rulesets.id})`
        : undefined,
      // τα αρχειοθετημένα («σβησμένα») μόνο όταν ζητηθούν
      q.archived ? isNotNull(rulesets.archivedAt) : isNull(rulesets.archivedAt),
    );
    const items = await this.db.select().from(rulesets).where(where).orderBy(rulesets.name).limit(q.pageSize).offset(offset(q));
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(rulesets).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }

  async get(id: number) {
    const rs = await this.db.query.rulesets.findFirst({
      where: eq(rulesets.id, id),
      with: {
        // τα rules με την σειρα τους, και απο το καθε rule μονο id, ονομα, περιγραφη (δεν χρειαζομαστε τον κωδικα εδω)
        rules: { orderBy: [asc(rulesetRules.order)], with: { rule: { columns: { id: true, name: true, description: true, archivedAt: true } } } },
        steps: { with: { step: { with: { workflow: { columns: { id: true, name: true } } } } } },
        customers: { with: { customer: { columns: { id: true, name: true, customerNumber: true } } } },
      },
    });
    if (!rs) throw new NotFoundException(`Ruleset ${id} not found`);
    return {
      ...rs,
      // τα αρχειοθετημένα rules δεν φαίνονται· η θέση τους κρατιέται για την επαναφορά (βλ. setRules)
      rules: rs.rules.filter((r) => !r.rule.archivedAt).map(({ rule: { archivedAt: _a, ...rule }, order }) => ({ ...rule, order })),
      steps: rs.steps.map((s) => ({ id: s.step.id, name: s.step.name, workflow: s.step.workflow })),
      // ταξινομουμε τους πελατες με το νουμερο τους για να φαινονται παντα με την ιδια σειρα
      customers: rs.customers.map((c) => c.customer).sort((a, b) => a.customerNumber.localeCompare(b.customerNumber)),
    };
  }

  // σαν το setLinks αλλα κραταει και την σειρα (order = η θεση στον πινακα)
  // Τα αρχειοθετημένα rules δεν τα βλέπει η φόρμα, οπότε δεν τα στέλνει: μένουν στο τέλος για να γυρίσουν με την επαναφορά.
  private async setRules(tx: any, id: number, ruleIds?: number[]) {
    if (ruleIds === undefined) return;
    const archived: number[] = (await tx.select({ id: rulesetRules.ruleId }).from(rulesetRules)
      .innerJoin(rules, eq(rules.id, rulesetRules.ruleId))
      .where(and(eq(rulesetRules.rulesetId, id), isNotNull(rules.archivedAt))).orderBy(asc(rulesetRules.order)))
      .map((r: { id: number }) => r.id).filter((r: number) => !ruleIds.includes(r));
    await tx.delete(rulesetRules).where(eq(rulesetRules.rulesetId, id));
    const all = [...ruleIds, ...archived];
    if (all.length) await tx.insert(rulesetRules).values(all.map((ruleId, order) => ({ rulesetId: id, ruleId, order })));
  }

  async create(dto: CreateRulesetDto, author: string) {
    const id = await this.db.transaction(async (tx) => {
      const [rs] = await tx.insert(rulesets)
        // το ?? null ειναι γιατι στο create δεν θελουμε undefined, θελουμε null στην βαση
        .values({ ...settingsValues(dto), name: dto.name, description: dto.description, trigger: blankToNull(dto.trigger) ?? null }).returning();
      await setLinks(tx, rulesetSteps, rulesetSteps.rulesetId, rs.id, 'stepId', 'rulesetId', dto.stepIds);
      await setLinks(tx, rulesetCustomers, rulesetCustomers.rulesetId, rs.id, 'customerId', 'rulesetId', dto.customerIds);
      await this.setRules(tx, rs.id, dto.ruleIds);
      await this.changes.log({ entityType: 'Ruleset', entityId: rs.id, action: 'create', reason: dto.reason, author }, tx);
      return rs.id;
    }).catch(duplicateMyclaimId);
    return this.get(id);
  }

  /**
   * Αντιγραφή: νέο ruleset με νέο όνομα, ίδια περιγραφή, trigger, πελάτες και rules (με την ίδια σειρά).
   * Τα βήματα workflow ΔΕΝ αντιγράφονται, για να μην τρέχουν κατά λάθος δύο rulesets στο ίδιο βήμα.
   */
  async copy(id: number, name: string, author: string) {
    const src = await this.get(id);
    const reason = `Αντιγραφή από «${src.name}» (#${src.id})`;
    const newId = await this.db.transaction(async (tx) => {
      const [rs] = await tx.insert(rulesets).values({
        name: name.trim(), description: src.description, trigger: src.trigger, environmentId: src.environmentId,
        network: src.network, triggerType: src.triggerType, moment: src.moment, validFor: src.validFor, library: src.library,
        workflows: src.workflows, triggeringRoles: src.triggeringRoles,
        clearTrafficLight: src.clearTrafficLight, relevantForInvoicing: src.relevantForInvoicing, automatic: src.automatic,
        applyOnlyOnValidStatus: src.applyOnlyOnValidStatus,
      }).returning();
      await setLinks(tx, rulesetCustomers, rulesetCustomers.rulesetId, rs.id, 'customerId', 'rulesetId', src.customers.map((c) => c.id));
      await this.setRules(tx, rs.id, src.rules.map((r) => r.id));
      await this.changes.log({ entityType: 'Ruleset', entityId: rs.id, action: 'create', reason, author }, tx);
      return rs.id;
    });
    return this.get(newId);
  }

  async update(id: number, dto: UpdateRulesetDto, author: string) {
    await this.db.transaction(async (tx) => {
      const { reason, stepIds, ruleIds, customerIds, trigger, name, description } = dto;
      const res = await tx.update(rulesets)
        // το trigger το βαζουμε μονο αν σταλθηκε, αλιως θα το σβηναμε καθε φορα
        .set({ ...settingsValues(dto), name, description, ...(trigger !== undefined ? { trigger: blankToNull(trigger) } : {}), updatedAt: new Date() })
        .where(eq(rulesets.id, id)).returning({ id: rulesets.id });
      if (!res.length) throw new NotFoundException(`Ruleset ${id} not found`);
      await setLinks(tx, rulesetSteps, rulesetSteps.rulesetId, id, 'stepId', 'rulesetId', stepIds);
      await setLinks(tx, rulesetCustomers, rulesetCustomers.rulesetId, id, 'customerId', 'rulesetId', customerIds);
      await this.setRules(tx, id, ruleIds);
      await this.changes.log({ entityType: 'Ruleset', entityId: id, action: 'update', reason, author }, tx);
    }).catch(duplicateMyclaimId);
    return this.get(id);
  }

  /** Αρχειοθέτηση («διαγραφή») και επαναφορά: κρύβεται παντού, οι συνδέσεις του (πελάτες, βήματα, rules) μένουν. */
  async setArchived(id: number, archived: boolean, reason: string, author: string) {
    await this.db.transaction(async (tx) => {
      const [rs] = await tx.select({ archivedAt: rulesets.archivedAt }).from(rulesets).where(eq(rulesets.id, id)).for('update');
      if (!rs) throw new NotFoundException(`Ruleset ${id} not found`);
      if (Boolean(rs.archivedAt) === archived) throw new ConflictException(archived ? 'Ruleset is already archived' : 'Ruleset is not archived');
      await tx.update(rulesets).set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() }).where(eq(rulesets.id, id));
      await this.changes.log({ entityType: 'Ruleset', entityId: id, action: archived ? 'archive' : 'restore', reason: reason.trim(), author }, tx);
    });
    return this.get(id);
  }
}

@ApiTags('rulesets') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('rulesets')
export class RulesetsController {
  constructor(private svc: RulesetsService) {}
  // GET /rulesets και GET /rulesets/:id
  @Get() list(@Query() q: ListQuery) { return this.svc.list(q); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }
  @Roles('admin', 'editor') @Post()
  create(@Body() dto: CreateRulesetDto, @CurrentUser() p: Principal) { return this.svc.create(dto, authorOf(p)); }
  @Roles('admin', 'editor') @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateRulesetDto, @CurrentUser() p: Principal) {
    return this.svc.update(id, dto, authorOf(p));
  }
  // POST /rulesets/5/copy - αντιγραφο με νεο ονομα (χωρις τα βηματα workflow)
  @Roles('admin', 'editor') @Post(':id/copy')
  copy(@Param('id', ParseIntPipe) id: number, @Body() dto: CopyDto, @CurrentUser() p: Principal) {
    return this.svc.copy(id, dto.name, authorOf(p));
  }
  // «διαγραφή»: το ruleset κρύβεται παντού, οι συνδέσεις του μένουν για την επαναφορά
  @Roles('admin', 'editor') @Post(':id/archive') @ApiOperation({ summary: 'Αρχειοθέτηση (διαγραφή) ruleset' })
  archive(@Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto, @CurrentUser() p: Principal) {
    return this.svc.setArchived(id, true, dto.reason, authorOf(p));
  }
  @Roles('admin', 'editor') @Post(':id/restore') @ApiOperation({ summary: 'Επαναφορά αρχειοθετημένου ruleset' })
  restore(@Param('id', ParseIntPipe) id: number, @Body() dto: ReasonDto, @CurrentUser() p: Principal) {
    return this.svc.setArchived(id, false, dto.reason, authorOf(p));
  }
}

@Module({ controllers: [RulesetsController], providers: [RulesetsService] })
export class RulesetsModule {}
