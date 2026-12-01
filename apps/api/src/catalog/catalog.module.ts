// Customers & Environments.
// Ο πελάτης είναι το κεντρικό σημείο του portal:
//   GET /customers/:customerNumber          → workflows, rules, rulesets (μέσω workflows)
//   GET /customers/:customerNumber/history  → μόνο οι αλλαγές που αφορούν τον πελάτη
import { BadRequestException, Body, ConflictException, Controller, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, IsUrl, Matches, Max, Min, ValidateIf, MaxLength } from 'class-validator';
import { and, desc, eq, exists, ilike, inArray, or, sql, SQL } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import {
  changeLog, CUSTOMER_NUMBER_RE, customerRequests, customers, environments, ruleCustomers, ruleEnvironments, rules, rulesetCustomers, rulesets, rulesetSteps,
  ruleVersions, workflowCustomers, workflows, workflowSteps,
} from '../db/schema';
import { ListQuery, offset } from '../common/pagination';
import { ChangeLogService } from '../common/changelog.service';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';

// τα μυνηματα λαθους, τα βαλαμε σε σταθερες για να ειναι ιδια παντου
const NUMBER_MESSAGE = 'customerNumber must be exactly 7 digits';
const GIT_MESSAGE = 'gitUrl must be a valid http(s) URL';
// require_tld: false για να περνανε και εσωτερικα urls χωρις .com (π.χ. http://gitlab/...)
const GIT_URL_OPTIONS = { require_protocol: true, protocols: ['http', 'https'], require_tld: false };

class CreateCustomerDto {
  @ApiProperty({ example: '3131411', description: 'Ακριβώς 7 ψηφία' })
  @IsString() @MaxLength(MAX.short) @Matches(CUSTOMER_NUMBER_RE, { message: NUMBER_MESSAGE }) customerNumber: string;
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiPropertyOptional({ example: 'https://git.example.com/dat/atlantiki' })
  // το ValidateIf σημαινει: αν στειλει κενο string μην ελεγξεις το url (κενο = δεν εχει git)
  @IsOptional() @ValidateIf((o) => o.gitUrl !== '') @MaxLength(MAX.url) @IsUrl(GIT_URL_OPTIONS, { message: GIT_MESSAGE }) gitUrl?: string;
}
class UpdateCustomerDto {
  @ApiPropertyOptional({ description: 'Νέος αριθμός (ακριβώς 7 ψηφία)' })
  @IsOptional() @IsString() @MaxLength(MAX.short) @Matches(CUSTOMER_NUMBER_RE, { message: NUMBER_MESSAGE }) customerNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional({ nullable: true, description: 'Κενό ή null → αφαιρείται' })
  @IsOptional() @ValidateIf((o) => o.gitUrl !== '') @MaxLength(MAX.url) @IsUrl(GIT_URL_OPTIONS, { message: GIT_MESSAGE }) gitUrl?: string | null;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
// φιλτρα για το ιστορικο του πελατη
class HistoryQuery {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 50;
  @ApiPropertyOptional({ description: 'Μόνο ό,τι αφορά αυτό το περιβάλλον' })
  @IsOptional() @Type(() => Number) @IsInt() environmentId?: number;
}
class CreateEnvironmentDto {
  @ApiProperty({ example: 'test' }) @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
}

@ApiTags('customers') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('customers')
export class CustomersController {
  // εδω δεν εχουμε ξεχωριστο service, τα queries ειναι κατευθειαν στον controller (ξερω, δεν ειναι πολυ σωστο)
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  @Get()
  async list(@Query() q: ListQuery) {
    // Αριθμοί: ταίριασμα από την αρχή (prefix). Όνομα: οπουδήποτε.
    const where = q.search
      ? or(ilike(customers.customerNumber, `${q.search}%`), ilike(customers.name, `%${q.search}%`))
      : undefined;
    const items = await this.db.select().from(customers).where(where)
      .orderBy(customers.customerNumber).limit(q.pageSize).offset(offset(q));
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(customers).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }

  private async findByNumber(customerNumber: string) {
    // πρωτα ελεγχουμε οτι ειναι 7 ψηφια για να γυρισουμε 400 και οχι 404
    if (!CUSTOMER_NUMBER_RE.test(customerNumber)) throw new BadRequestException(NUMBER_MESSAGE);
    const [customer] = await this.db.select().from(customers).where(eq(customers.customerNumber, customerNumber));
    if (!customer) throw new NotFoundException(`Customer ${customerNumber} not found`);
    return customer;
  }

  /** Τα workflows, rules και rulesets ενός πελάτη (προαιρετικά μόνο ενός περιβάλλοντος). */
  private async children(cid: number, environmentId?: number) {
    // 1. τα workflows του πελατη (innerJoin = μονο αυτα που ειναι συνδεδεμενα με αυτον τον πελατη)
    // τα workflows αιτηματων δεν εχουν πελατες στον workflow_customers, οποτε δεν εμφανιζονται εδω (ετσι το θελαμε)
    const wfs = await this.db
      .select({
        id: workflows.id, name: workflows.name, description: workflows.description, trigger: workflows.trigger,
        environmentId: workflows.environmentId, updatedAt: workflows.updatedAt,
      })
      .from(workflows)
      .innerJoin(workflowCustomers, and(eq(workflowCustomers.workflowId, workflows.id), eq(workflowCustomers.customerId, cid)))
      .where(environmentId ? eq(workflows.environmentId, environmentId) : undefined)
      .orderBy(workflows.name);

    // 2. τα rules του πελατη, μαζι με την τρεχουσα εκδοση και τα περιβαλλοντα σε πινακα
    const ruleRows = await this.db
      .select({
        id: rules.id, name: rules.name, description: rules.description, myclaimId: rules.myclaimId,
        source: rules.source, updatedAt: rules.updatedAt,
        currentVersion: sql<number>`(select max(${ruleVersions.version}) from ${ruleVersions} where ${ruleVersions.ruleId} = ${rules.id})`,
        // το array_agg μαζευει τα ids σε πινακα, και το coalesce βαζει {} (αδειο) αν δεν εχει κανενα
        environmentIds: sql<number[]>`coalesce((select array_agg(${ruleEnvironments.environmentId} order by ${ruleEnvironments.environmentId}) from ${ruleEnvironments} where ${ruleEnvironments.ruleId} = ${rules.id}), '{}')`,
      })
      .from(rules)
      .innerJoin(ruleCustomers, and(eq(ruleCustomers.ruleId, rules.id), eq(ruleCustomers.customerId, cid)))
      .where(
        environmentId
          ? exists(this.db.select().from(ruleEnvironments).where(and(eq(ruleEnvironments.ruleId, rules.id), eq(ruleEnvironments.environmentId, environmentId))))
          : undefined,
      )
      .orderBy(rules.name);

    // Rulesets: όσα τρέχουν σε βήματα των workflows του πελάτη + όσα ανήκουν απευθείας στον πελάτη
    // (π.χ. τρέχουν σε event όπως «Εκχώρηση συνεργάτη» και όχι σε αλλαγή κατάστασης).
    const rsColumns = { id: rulesets.id, name: rulesets.name, description: rulesets.description, trigger: rulesets.trigger, updatedAt: rulesets.updatedAt };
    const wfIds = wfs.map((w) => w.id);
    // αν ο πελατης δεν εχει workflows δεν κανουμε καν το query, δεν θα εβρισκε τιποτα ετσι κι αλιως
    const rsRows = wfIds.length
      ? await this.db
        .select({
          ...rsColumns,
          stepId: workflowSteps.id, stepName: workflowSteps.name, workflowId: workflows.id, workflowName: workflows.name,
        })
        .from(rulesetSteps)
        .innerJoin(rulesets, eq(rulesets.id, rulesetSteps.rulesetId))
        .innerJoin(workflowSteps, eq(workflowSteps.id, rulesetSteps.stepId))
        .innerJoin(workflows, eq(workflows.id, workflowSteps.workflowId))
        .where(inArray(workflows.id, wfIds))
        .orderBy(rulesets.name, workflows.name, workflowSteps.order)
      : [];
    // 3β. rulesets που ειναι κατευθειαν στον πελατη
    const directRows = await this.db.select(rsColumns).from(rulesets)
      .innerJoin(rulesetCustomers, and(eq(rulesetCustomers.rulesetId, rulesets.id), eq(rulesetCustomers.customerId, cid)));

    type CustomerRuleset = {
      id: number; name: string; description: string | null; trigger: string | null; updatedAt: Date;
      /** true όταν ο πελάτης έχει το ruleset απευθείας (όχι μόνο μέσω workflow) */
      direct: boolean;
      usedIn: { workflow: { id: number; name: string }; step: { id: number; name: string } }[];
    };
    // ενωνουμε τα δυο αποτελεσματα: καθε ruleset μια φορα, με ολα τα βηματα που χρησιμοποιειτε
    const byRuleset = new Map<number, CustomerRuleset>();
    const entry = (r: typeof directRows[number]) =>
      // αυτο το byRuleset.set(...).get(...) ειναι λιγο κολπο: το set γυρναει το ιδιο το map, οποτε μετα κανουμε get
      byRuleset.get(r.id) ?? byRuleset.set(r.id, { ...r, direct: false, usedIn: [] }).get(r.id)!;
    for (const r of rsRows) {
      entry(r).usedIn.push({ workflow: { id: r.workflowId, name: r.workflowName }, step: { id: r.stepId, name: r.stepName } });
    }
    for (const r of directRows) entry(r).direct = true;
    const rulesetList = [...byRuleset.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { workflows: wfs, rules: ruleRows, rulesets: rulesetList };
  }

  @Get(':customerNumber')
  @ApiOperation({ summary: 'Ο πελάτης με τα workflows, rules και rulesets (μέσω workflows) του' })
  // GET /customers/1234567 - ο πελατης με ολα του
  async overview(@Param('customerNumber') customerNumber: string) {
    const customer = await this.findByNumber(customerNumber);
    return { ...customer, ...(await this.children(customer.id)) };
  }

  @Get(':customerNumber/history')
  @ApiOperation({ summary: 'Ιστορικό αλλαγών μόνο για τον πελάτη, τα workflows/rules του και τα rulesets των workflows του' })
  async history(@Param('customerNumber') customerNumber: string, @Query() q: HistoryQuery) {
    const customer = await this.findByNumber(customerNumber);
    // παιρνουμε τα workflows/rules/rulesets του για να ξερουμε ποιες εγγραφες του ιστορικου τον αφορουν
    const c = await this.children(customer.id, q.environmentId);

    // Αιτήματα πελάτη και τα workflows τους (αυτά δεν έχουν περιβάλλον → φαίνονται σε κάθε φίλτρο).
    const requests = await this.db
      .select({ id: customerRequests.id, title: customerRequests.title, workflowId: workflows.id, workflowName: workflows.name })
      .from(customerRequests).leftJoin(workflows, eq(workflows.requestId, customerRequests.id))
      .where(eq(customerRequests.customerId, customer.id));

    // map απο 'Τυπος:id' σε ονομα, για να δειχνει το frontend ονοματα και οχι σκετα νουμερα
    const names = new Map<string, string>([[`Customer:${customer.id}`, customer.name]]);
    c.workflows.forEach((w) => names.set(`Workflow:${w.id}`, w.name));
    c.rules.forEach((r) => names.set(`Rule:${r.id}`, r.name));
    c.rulesets.forEach((r) => names.set(`Ruleset:${r.id}`, r.name));
    requests.forEach((r) => {
      names.set(`CustomerRequest:${r.id}`, r.title);
      if (r.workflowId) names.set(`Workflow:${r.workflowId}`, r.workflowName!);
    });

    // βοηθητικο: 'ολες οι εγγραφες τυπου type με id μεσα στα ids'. αν ειναι αδειο γυρναει undefined (το or το αγνοει)
    const scope = (type: string, ids: number[]): SQL | undefined =>
      ids.length ? and(eq(changeLog.entityType, type), inArray(changeLog.entityId, ids)) : undefined;
    const where = or(
      and(eq(changeLog.entityType, 'Customer'), eq(changeLog.entityId, customer.id)),
      scope('Workflow', [...c.workflows.map((w) => w.id), ...requests.flatMap((r) => (r.workflowId ? [r.workflowId] : []))]),
      scope('Rule', c.rules.map((r) => r.id)),
      scope('Ruleset', c.rulesets.map((r) => r.id)),
      scope('CustomerRequest', requests.map((r) => r.id)),
    );

    const rows = await this.db.select().from(changeLog).where(where)
      .orderBy(desc(changeLog.createdAt), desc(changeLog.id))
      .limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(changeLog).where(where);
    return {
      // αν δεν βρουμε ονομα (π.χ. σβηστηκε) βαζουμε null
      items: rows.map((e) => ({ ...e, entityName: names.get(`${e.entityType}:${e.entityId}`) ?? null })),
      total: count, page: q.page, pageSize: q.pageSize,
    };
  }

  @Roles('admin', 'editor') @Patch(':customerNumber') @ApiOperation({ summary: 'Όνομα / αριθμός / Git URL πελάτη' })
  async update(@Param('customerNumber') customerNumber: string, @Body() dto: UpdateCustomerDto, @CurrentUser() p: Principal) {
    const current = await this.findByNumber(customerNumber);
    // αν αλαζει το νουμερο, ελεγχουμε μηπως το εχει ηδη αλλος πελατης
    if (dto.customerNumber && dto.customerNumber !== customerNumber) {
      const [dup] = await this.db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, dto.customerNumber));
      if (dup) throw new ConflictException('Customer number already exists');
    }
    return this.db.transaction(async (tx) => {
      const [c] = await tx.update(customers)
        .set({
          ...(dto.customerNumber ? { customerNumber: dto.customerNumber } : {}),
          ...(dto.name ? { name: dto.name.trim() } : {}),
          // αν στειλει κενο η null σβηνουμε το git url
          ...(dto.gitUrl !== undefined ? { gitUrl: dto.gitUrl?.trim() || null } : {}),
        })
        .where(eq(customers.id, current.id)).returning();
      await this.changes.log({ entityType: 'Customer', entityId: c.id, action: 'update', reason: dto.reason, author: authorOf(p) }, tx);
      return c;
    });
  }

  @Roles('admin', 'editor') @Post()
  async create(@Body() dto: CreateCustomerDto, @CurrentUser() p: Principal) {
    const [dup] = await this.db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, dto.customerNumber));
    if (dup) throw new ConflictException('Customer number already exists');
    return this.db.transaction(async (tx) => {
      const [c] = await tx.insert(customers)
        .values({ customerNumber: dto.customerNumber, name: dto.name.trim(), gitUrl: dto.gitUrl?.trim() || null })
        .returning();
      await this.changes.log({ entityType: 'Customer', entityId: c.id, action: 'create', author: authorOf(p) }, tx);
      return c;
    });
  }
}

@ApiTags('environments') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('environments')
export class EnvironmentsController {
  constructor(@InjectDb() private db: DB) {}

  // GET /environments - ολα τα περιβαλλοντα
  @Get() list() { return this.db.select().from(environments).orderBy(environments.name); }

  // μονο ο admin φτιαχνει περιβαλλοντα
  @Roles('admin') @Post()
  async create(@Body() dto: CreateEnvironmentDto) {
    const [dup] = await this.db.select({ id: environments.id }).from(environments).where(eq(environments.name, dto.name));
    if (dup) throw new ConflictException('Environment already exists');
    const [e] = await this.db.insert(environments).values(dto).returning();
    return e;
  }
}

@Module({ controllers: [CustomersController, EnvironmentsController] })
export class CatalogModule {}
