// Customers & Environments.
// Ο πελάτης είναι το κεντρικό σημείο του portal:
//   GET /customers/:customerNumber          → workflows, rules, rulesets (μέσω workflows)
//   GET /customers/:customerNumber/history  → μόνο οι αλλαγές που αφορούν τον πελάτη
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Module, NotFoundException, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUrl, Matches, Max, Min, ValidateIf, MaxLength } from 'class-validator';
import { and, desc, eq, exists, getTableColumns, ilike, inArray, isNull, notInArray, or, sql, SQL } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import {
  changeLog, CUSTOMER_NUMBER_RE, CUSTOMER_TYPES, type CustomerType, customerAssociations, customerProducts, customerRequests, customers, products, environments, ruleCustomers, ruleEnvironments, rules, rulesetCustomers, rulesets, rulesetSteps,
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
const ASSOCIATED_MESSAGE = 'associatedNumbers must be 7-digit customer numbers';
const MAX_ASSOCIATED = 50;
type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
// Η λίστα πελατών ΔΕΝ φέρνει την περιγραφή (μέχρι 100.000 χαρακτήρες ο καθένας) — μόνο το GET /customers/:n.
const { description: _d, descriptionUpdatedAt: _da, descriptionUpdatedBy: _db, ...LIST_COLUMNS } = getTableColumns(customers);

class CreateCustomerDto {
  @ApiProperty({ example: '3131411', description: 'Ακριβώς 7 ψηφία' })
  @IsString() @MaxLength(MAX.short) @Matches(CUSTOMER_NUMBER_RE, { message: NUMBER_MESSAGE }) customerNumber: string;
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiProperty({ enum: CUSTOMER_TYPES, description: 'Ρόλος πελάτη (υποχρεωτικός)' }) @IsIn(CUSTOMER_TYPES) type: CustomerType;
  @ApiPropertyOptional({ example: 'https://git.example.com/dat/atlantiki' })
  // το ValidateIf σημαινει: αν στειλει κενο string μην ελεγξεις το url (κενο = δεν εχει git)
  @IsOptional() @ValidateIf((o) => o.gitUrl !== '') @MaxLength(MAX.url) @IsUrl(GIT_URL_OPTIONS, { message: GIT_MESSAGE }) gitUrl?: string;
  @ApiPropertyOptional({ type: [String], example: ['1234567'], description: 'Συνεργαζόμενοι αριθμοί πελάτη (7 ψηφία)' })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ASSOCIATED) @Matches(CUSTOMER_NUMBER_RE, { each: true, message: ASSOCIATED_MESSAGE })
  associatedNumbers?: string[];
}
class UpdateCustomerDto {
  @ApiPropertyOptional({ description: 'Νέος αριθμός (ακριβώς 7 ψηφία)' })
  @IsOptional() @IsString() @MaxLength(MAX.short) @Matches(CUSTOMER_NUMBER_RE, { message: NUMBER_MESSAGE }) customerNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional({ enum: CUSTOMER_TYPES }) @IsOptional() @IsIn(CUSTOMER_TYPES) type?: CustomerType;
  @ApiPropertyOptional({ nullable: true, description: 'Κενό ή null → αφαιρείται' })
  @IsOptional() @ValidateIf((o) => o.gitUrl !== '') @MaxLength(MAX.url) @IsUrl(GIT_URL_OPTIONS, { message: GIT_MESSAGE }) gitUrl?: string | null;
  @ApiPropertyOptional({ type: [String], description: 'Αντικαθιστά ΟΛΗ τη λίστα συνεργαζόμενων αριθμών ([] = καμία)' })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_ASSOCIATED) @Matches(CUSTOMER_NUMBER_RE, { each: true, message: ASSOCIATED_MESSAGE })
  associatedNumbers?: string[];
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
class UpdateDescriptionDto {
  @ApiProperty({ type: String, nullable: true, description: 'Markdown. Κενό ή null -> σβήνεται' })
  // null επιτρεπεται (σβησιμο)· αν λειπει τελειως το πεδιο, το IsString αποτυγχανει -> 400
  @ValidateIf((o) => o.description !== null) @IsString() @MaxLength(MAX.description) description: string | null;
  @ApiPropertyOptional({
    type: String, nullable: true,
    description: 'Το descriptionUpdatedAt που είχε φορτώσει ο client (null = δεν υπήρχε περιγραφή). Αν άλλαξε στο μεταξύ -> 409. Αν λείπει, δεν γίνεται έλεγχος.',
  })
  @IsOptional() @IsISO8601() baseUpdatedAt?: string | null;
}
class DeleteCustomerDto {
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
    const items = await this.db.select(LIST_COLUMNS).from(customers).where(where)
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

  /**
   * Οι συνεργαζόμενοι αριθμοί ενός πελάτη, και από τις δύο μεριές: όσους δήλωσε ο ίδιος + όσους πελάτες
   * τον έχουν δηλώσει. Για όσους υπάρχουν στο portal επιστρέφεται και όνομα/ρόλος (αλλιώς null).
   */
  private async associated(c: { id: number; customerNumber: string }) {
    const direct = await this.db.select({ n: customerAssociations.associatedNumber }).from(customerAssociations)
      .where(eq(customerAssociations.customerId, c.id));
    const reverse = await this.db.select({ n: customers.customerNumber }).from(customerAssociations)
      .innerJoin(customers, eq(customers.id, customerAssociations.customerId))
      .where(eq(customerAssociations.associatedNumber, c.customerNumber));
    const numbers = [...new Set([...direct, ...reverse].map((r) => r.n))].filter((n) => n !== c.customerNumber).sort();
    if (!numbers.length) return [];
    const known = await this.db.select({ customerNumber: customers.customerNumber, name: customers.name, type: customers.type })
      .from(customers).where(inArray(customers.customerNumber, numbers));
    const byNumber = new Map(known.map((k) => [k.customerNumber, k]));
    return numbers.map((n) => byNumber.get(n) ?? { customerNumber: n, name: null, type: null });
  }

  /**
   * Ορίζει τους συνεργαζόμενους αριθμούς ώστε να είναι ΑΚΡΙΒΩΣ η λίστα. Με pruneReverse σβήνει και όσες
   * συνδέσεις είχαν κάνει άλλοι πελάτες προς αυτόν και δεν είναι πια στη λίστα (αφού φαίνονται κι εδώ).
   */
  private async setAssociations(tx: Tx, c: { id: number; customerNumber: string }, list: string[], pruneReverse: boolean) {
    const numbers = [...new Set(list)].filter((n) => n !== c.customerNumber);
    await tx.delete(customerAssociations).where(eq(customerAssociations.customerId, c.id));
    if (numbers.length) await tx.insert(customerAssociations).values(numbers.map((n) => ({ customerId: c.id, associatedNumber: n })));
    if (pruneReverse) {
      const owners = this.db.select({ id: customers.id }).from(customers)
        .where(numbers.length ? notInArray(customers.customerNumber, numbers) : undefined);
      await tx.delete(customerAssociations)
        .where(and(eq(customerAssociations.associatedNumber, c.customerNumber), inArray(customerAssociations.customerId, owners)));
    }
  }

  /** Τα προϊόντα του πελάτη, αλφαβητικά. */
  private productsOf(cid: number, db: DB | Tx = this.db) {
    return db.select({ id: products.id, name: products.name }).from(customerProducts)
      .innerJoin(products, eq(products.id, customerProducts.productId))
      .where(eq(customerProducts.customerId, cid))
      .orderBy(sql`lower(${products.name})`, products.id);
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
      .where(and(
        isNull(rules.archivedAt),
        environmentId
          ? exists(this.db.select().from(ruleEnvironments).where(and(eq(ruleEnvironments.ruleId, rules.id), eq(ruleEnvironments.environmentId, environmentId))))
          : undefined,
      ))
      .orderBy(rules.name);

    // Rulesets: όσα τρέχουν σε βήματα των workflows του πελάτη + όσα ανήκουν απευθείας στον πελάτη
    // (π.χ. τρέχουν σε event όπως «Εκχώρηση συνεργάτη» και όχι σε αλλαγή κατάστασης).
    const rsColumns = { id: rulesets.id, name: rulesets.name, description: rulesets.description, trigger: rulesets.trigger, environmentId: rulesets.environmentId, updatedAt: rulesets.updatedAt };
    // ruleset χωρίς περιβάλλον φαίνεται σε όλα
    const rsEnv = environmentId ? or(isNull(rulesets.environmentId), eq(rulesets.environmentId, environmentId)) : undefined;
    const wfIds = wfs.map((w) => w.id);
    // αν ο πελατης δεν εχει workflows δεν κανουμε καν το query, δεν θα εβρισκε τιποτα ετσι κι αλιως
    const rsRows = wfIds.length
      ? await this.db
        .select({
          ...rsColumns,
          stepId: workflowSteps.id, stepName: workflowSteps.name, workflowId: workflows.id, workflowName: workflows.name,
        })
        .from(rulesetSteps)
        .innerJoin(rulesets, and(eq(rulesets.id, rulesetSteps.rulesetId), isNull(rulesets.archivedAt)))
        .innerJoin(workflowSteps, eq(workflowSteps.id, rulesetSteps.stepId))
        .innerJoin(workflows, eq(workflows.id, workflowSteps.workflowId))
        .where(and(inArray(workflows.id, wfIds), rsEnv))
        .orderBy(rulesets.name, workflows.name, workflowSteps.order)
      : [];
    // 3β. rulesets που ειναι κατευθειαν στον πελατη
    const directRows = await this.db.select(rsColumns).from(rulesets)
      .innerJoin(rulesetCustomers, and(eq(rulesetCustomers.rulesetId, rulesets.id), eq(rulesetCustomers.customerId, cid)))
      .where(and(isNull(rulesets.archivedAt), rsEnv));

    type CustomerRuleset = {
      id: number; name: string; description: string | null; trigger: string | null; environmentId: number | null; updatedAt: Date;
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
    return {
      ...customer, associated: await this.associated(customer), products: await this.productsOf(customer.id),
      ...(await this.children(customer.id)),
    };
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
    // σε ποια περιβάλλοντα ανήκει ό,τι άλλαξε (τα rules μπορεί να είναι σε πολλά)
    const envs = new Map<string, number[]>();
    c.rules.forEach((r) => envs.set(`Rule:${r.id}`, r.environmentIds));
    c.workflows.forEach((w) => w.environmentId && envs.set(`Workflow:${w.id}`, [w.environmentId]));
    c.rulesets.forEach((r) => r.environmentId && envs.set(`Ruleset:${r.id}`, [r.environmentId]));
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
      items: rows.map((e) => ({ ...e, entityName: names.get(`${e.entityType}:${e.entityId}`) ?? null, environmentIds: envs.get(`${e.entityType}:${e.entityId}`) ?? [] })),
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
      const changes = {
        ...(dto.customerNumber ? { customerNumber: dto.customerNumber } : {}),
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        // αν στειλει κενο η null σβηνουμε το git url
        ...(dto.gitUrl !== undefined ? { gitUrl: dto.gitUrl?.trim() || null } : {}),
      };
      // το drizzle δεν δεχεται update χωρις τιμες (π.χ. αλλαζουν μονο οι συνεργαζομενοι αριθμοι)
      const [c] = Object.keys(changes).length
        ? await tx.update(customers).set(changes).where(eq(customers.id, current.id)).returning()
        : [current];
      // αλλαξε ο αριθμος: οι αλλοι πελατες που τον ειχαν δηλωσει να δειχνουν στον νεο
      if (c.customerNumber !== current.customerNumber) {
        await tx.update(customerAssociations).set({ associatedNumber: c.customerNumber })
          .where(eq(customerAssociations.associatedNumber, current.customerNumber));
      }
      if (dto.associatedNumbers !== undefined) await this.setAssociations(tx, c, dto.associatedNumbers, true);
      await this.changes.log({ entityType: 'Customer', entityId: c.id, action: 'update', reason: dto.reason, author: authorOf(p) }, tx);
      return c;
    });
  }

  /**
   * Περιγραφή πελάτη (markdown). Αντικαθιστά όλο το κείμενο. Δεν θέλει αιτιολογία· στο ιστορικό γράφεται
   * «description update» / «description clear» με τον χρήστη (όχι το ίδιο το κείμενο).
   * Αν στείλεις baseUpdatedAt και κάποιος άλλος την άλλαξε στο μεταξύ -> 409, για να μη χαθούν οι αλλαγές του.
   */
  @Roles('admin', 'editor') @Put(':customerNumber/description') @ApiOperation({ summary: 'Αποθήκευση περιγραφής πελάτη (markdown)' })
  async updateDescription(@Param('customerNumber') customerNumber: string, @Body() dto: UpdateDescriptionDto, @CurrentUser() p: Principal) {
    const current = await this.findByNumber(customerNumber);
    const text = dto.description?.replace(/\r\n?/g, '\n') ?? '';
    const description = text.trim() ? text : null;
    const result = (c: typeof current) =>
      ({ description: c.description, descriptionUpdatedAt: c.descriptionUpdatedAt, descriptionUpdatedBy: c.descriptionUpdatedBy });
    // ιδιο κειμενο: τιποτα να αλλαξει, ουτε εγγραφη στο ιστορικο
    if (description === current.description) return result(current);

    const author = authorOf(p);
    return this.db.transaction(async (tx) => {
      // ο ελεγχος γινεται μεσα στο ιδιο το UPDATE (where), οποτε δυο ταυτοχρονες αποθηκευσεις δεν περνανε και οι δυο
      const base = dto.baseUpdatedAt === undefined ? undefined : dto.baseUpdatedAt === null ? null : new Date(dto.baseUpdatedAt);
      const unchanged = base === undefined ? undefined
        : base === null ? sql`${customers.descriptionUpdatedAt} is null`
          : eq(customers.descriptionUpdatedAt, base);
      const [c] = await tx.update(customers)
        // η ωρα μπαινει απο εδω (ms), ωστε να γυρναει ακριβως ιδια στον client για τον επομενο ελεγχο
        .set({ description, descriptionUpdatedAt: new Date(), descriptionUpdatedBy: author })
        .where(and(eq(customers.id, current.id), unchanged)).returning();
      if (!c) throw new ConflictException('Description was changed by someone else in the meantime');
      await this.changes.log({
        entityType: 'Customer', entityId: c.id, action: description === null ? 'description clear' : 'description update', author,
      }, tx);
      return result(c);
    });
  }

  /**
   * Ανάθεση / αφαίρεση προϊόντος. Ένα endpoint ανά προϊόν (όχι όλη η λίστα), ώστε δυο γρήγορα κλικ
   * να μην πατάνε το ένα το άλλο. Idempotent: αν είναι ήδη έτσι, δεν αλλάζει τίποτα ούτε γράφεται ιστορικό.
   * Δεν θέλει αιτιολογία· γράφεται στο ιστορικό του πελάτη ως «product add "SPO"» / «product remove "SPO"».
   * Επιστρέφει τη νέα λίστα προϊόντων του πελάτη.
   */
  @Roles('admin', 'editor') @Put(':customerNumber/products/:productId') @ApiOperation({ summary: 'Ανάθεση προϊόντος στον πελάτη' })
  async addProduct(
    @Param('customerNumber') customerNumber: string, @Param('productId', ParseIntPipe) productId: number, @CurrentUser() p: Principal,
  ) {
    const c = await this.findByNumber(customerNumber);
    const [product] = await this.db.select().from(products).where(eq(products.id, productId));
    if (!product) throw new NotFoundException(`Product ${productId} not found`);
    return this.db.transaction(async (tx) => {
      const [added] = await tx.insert(customerProducts).values({ customerId: c.id, productId }).onConflictDoNothing().returning();
      if (added) {
        await this.changes.log({ entityType: 'Customer', entityId: c.id, action: `product add "${product.name}"`, author: authorOf(p) }, tx);
      }
      return this.productsOf(c.id, tx);
    });
  }

  @Roles('admin', 'editor') @Delete(':customerNumber/products/:productId') @ApiOperation({ summary: 'Αφαίρεση προϊόντος από τον πελάτη' })
  async removeProduct(
    @Param('customerNumber') customerNumber: string, @Param('productId', ParseIntPipe) productId: number, @CurrentUser() p: Principal,
  ) {
    const c = await this.findByNumber(customerNumber);
    return this.db.transaction(async (tx) => {
      const [removed] = await tx.delete(customerProducts)
        .where(and(eq(customerProducts.customerId, c.id), eq(customerProducts.productId, productId))).returning();
      if (removed) {
        const [product] = await tx.select({ name: products.name }).from(products).where(eq(products.id, productId));
        await this.changes.log({ entityType: 'Customer', entityId: c.id, action: `product remove "${product?.name ?? productId}"`, author: authorOf(p) }, tx);
      }
      return this.productsOf(c.id, tx);
    });
  }

  /**
   * Διαγραφή πελάτη (μόνο admin). Η βάση (onDelete cascade) σβήνει μαζί τα αιτήματά του και τα
   * workflows των αιτημάτων. Τα κοινά workflows / rules / rulesets / snippets ΔΕΝ σβήνονται:
   * απλώς αποσυνδέονται από τον πελάτη. Το ιστορικό μένει, με μια εγγραφή «delete».
   */
  @Roles('admin') @Delete(':customerNumber') @ApiOperation({ summary: 'Διαγραφή πελάτη (μαζί με τα αιτήματά του)' })
  async remove(@Param('customerNumber') customerNumber: string, @Body() dto: DeleteCustomerDto, @CurrentUser() p: Principal) {
    const current = await this.findByNumber(customerNumber);
    return this.db.transaction(async (tx) => {
      await tx.delete(customers).where(eq(customers.id, current.id));
      await this.changes.log({
        entityType: 'Customer', entityId: current.id, action: `delete "${current.customerNumber} ${current.name}"`,
        reason: dto.reason.trim(), author: authorOf(p),
      }, tx);
      return { deleted: current.customerNumber };
    });
  }

  @Roles('admin', 'editor') @Post()
  async create(@Body() dto: CreateCustomerDto, @CurrentUser() p: Principal) {
    const [dup] = await this.db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, dto.customerNumber));
    if (dup) throw new ConflictException('Customer number already exists');
    return this.db.transaction(async (tx) => {
      const [c] = await tx.insert(customers)
        .values({ customerNumber: dto.customerNumber, name: dto.name.trim(), type: dto.type, gitUrl: dto.gitUrl?.trim() || null })
        .returning();
      // σε νεο πελατη ΔΕΝ σβηνουμε οσους τον ειχαν ηδη δηλωσει (πριν καν υπαρξει στο portal)
      if (dto.associatedNumbers?.length) await this.setAssociations(tx, c, dto.associatedNumbers, false);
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
