// Αιτήματα πελάτη: ελεύθερο κείμενο ανά πελάτη, με αυτόματο author (από τη συνεδρία).
// Από ένα αίτημα μπορεί να φτιαχτεί workflow, που ζει ΜΟΝΟ μέσα στο αίτημα (όχι στα Workflows του πελάτη).
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException, Param,
  ParseIntPipe, Patch, Post,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { desc, eq, sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import {
  CUSTOMER_NUMBER_RE, customerRequests, customers, REQUEST_STATUSES, RequestStatus, workflows, workflowSteps,
} from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { MAX } from '../common/limits';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { WorkflowsModule } from '../workflows/workflows.module';
import { WorkflowsService } from '../workflows/workflows.service';

// ---------- DTOs ----------
// ΠΡΟΣΟΧΗ: εδω δεν υπαρχει πεδιο author! το βαζουμε εμεις απο τον συνδεδεμενο χρηστη
// αν το στειλει καποιος το ValidationPipe γυρναει 400 (forbidNonWhitelisted)
class CreateRequestDto {
  @ApiProperty({ example: 'Νέο πεδίο στο Deeplink' }) @IsString() @MaxLength(MAX.short) @IsNotEmpty() title: string;
  @ApiPropertyOptional({ description: 'Τι ζήτησε ο πελάτης (ελεύθερο κείμενο)' }) @IsOptional() @IsString() @MaxLength(MAX.long) body?: string;
  @ApiPropertyOptional({ enum: REQUEST_STATUSES, default: 'todo' }) @IsOptional() @IsIn(REQUEST_STATUSES) status?: RequestStatus;
  @ApiPropertyOptional({ description: 'Αν δοθεί, φτιάχνεται και workflow για το αίτημα (δεν μπαίνει στα Workflows του πελάτη)' })
  // αν ειναι αδειο η δεν σταλθηκε, δεν φτιαχνετε workflow
  @IsOptional() @IsString() @MaxLength(MAX.short) workflowName?: string;
}
// στο edit δεν αλαζει ο author, μενει αυτος που το εγραψε πρωτος
class UpdateRequestDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) body?: string;
  @ApiPropertyOptional({ enum: REQUEST_STATUSES }) @IsOptional() @IsIn(REQUEST_STATUSES) status?: RequestStatus;
  // υποχρεωτικο, εκτος αν αλλαζει ΜΟΝΟ το status (η αλλαγη status γραφεται ετσι κι αλλιως στο ιστορικο ως "status todo done")
  @ApiPropertyOptional({ description: 'Υποχρεωτικό, εκτός αν αλλάζει μόνο το status' })
  @ValidateIf((o: UpdateRequestDto) => o.title !== undefined || o.body !== undefined || o.status === undefined || o.reason !== undefined)
  @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason?: string;
}
class CreateRequestWorkflowDto {
  @ApiProperty({ example: 'Ροή για το νέο πεδίο' }) @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
}

// το trigger του workflow βγαινει αυτοματα απο τον τιτλο. το slice ειναι για να μην περασει το οριο
const triggerFor = (title: string) => `Αίτημα πελάτη: ${title}`.slice(0, MAX.short);

// ---------- Service ----------
@Injectable()
export class RequestsService {
  // χρειαζομαστε το WorkflowsService για να φτιαχνουμε τα workflows (για αυτο το import του WorkflowsModule κατω)
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService, private workflowsSvc: WorkflowsService) {}

  // απο τον 7ψηφιο αριθμο του πελατη βρισκουμε το εσωτερικο id του
  private async customerId(customerNumber: string) {
    if (!CUSTOMER_NUMBER_RE.test(customerNumber)) throw new BadRequestException('customerNumber must be exactly 7 digits');
    const [c] = await this.db.select({ id: customers.id }).from(customers).where(eq(customers.customerNumber, customerNumber));
    if (!c) throw new NotFoundException(`Customer ${customerNumber} not found`);
    return c.id;
  }

  /** Τα αιτήματα (νεότερα πρώτα), το καθένα με το workflow του αν υπάρχει. */
  // κοινο select για list και get για να μην γραφουμε τα ιδια δυο φορες
  // leftJoin γιατι τα περισσοτερα αιτηματα δεν εχουν workflow
  private select() {
    return this.db
      .select({
        id: customerRequests.id, customerId: customerRequests.customerId, title: customerRequests.title, body: customerRequests.body,
        status: customerRequests.status, author: customerRequests.author, createdAt: customerRequests.createdAt, updatedAt: customerRequests.updatedAt,
        workflowId: workflows.id, workflowName: workflows.name,
        // μετραμε ποσα βηματα εχει το workflow για να το δειχνει η καρτα
        workflowSteps: sql<number>`(select count(*)::int from ${workflowSteps} where ${workflowSteps.workflowId} = ${workflows.id})`,
      })
      .from(customerRequests)
      .leftJoin(workflows, eq(workflows.requestId, customerRequests.id));
  }

  // μετατρεπει την ισια γραμμη του select σε {..., workflow: {id, name, stepCount}} η workflow: null
  // ο τυπος ειναι λιγο τρελος αλλα απλα σημαινει 'μια γραμμη απο το select()'
  private shape(r: Awaited<ReturnType<RequestsService['select']>>[number]) {
    const { workflowId, workflowName, workflowSteps: steps, ...rest } = r;
    return { ...rest, workflow: workflowId ? { id: workflowId, name: workflowName!, stepCount: steps ?? 0 } : null };
  }

  async list(customerNumber: string) {
    const cid = await this.customerId(customerNumber);
    // τα πιο καινουργια πρωτα, και αν εχουν ιδια ωρα το μεγαλυτερο id πρωτο
    const rows = await this.select().where(eq(customerRequests.customerId, cid)).orderBy(desc(customerRequests.createdAt), desc(customerRequests.id));
    return rows.map((r) => this.shape(r));
  }

  async get(id: number) {
    const [r] = await this.select().where(eq(customerRequests.id, id));
    if (!r) throw new NotFoundException(`Request ${id} not found`);
    return this.shape(r);
  }

  async create(customerNumber: string, dto: CreateRequestDto, author: string) {
    const cid = await this.customerId(customerNumber);
    // αιτημα και workflow στο ιδιο transaction, για να μην μεινει αιτημα χωρις το workflow που ζητησες
    const id = await this.db.transaction(async (tx) => {
      const [r] = await tx.insert(customerRequests)
        .values({ customerId: cid, title: dto.title.trim(), body: dto.body ?? '', status: dto.status ?? 'todo', author })
        .returning({ id: customerRequests.id, title: customerRequests.title });
      await this.changes.log({ entityType: 'CustomerRequest', entityId: r.id, action: 'create', author }, tx);
      if (dto.workflowName?.trim()) {
        await this.workflowsSvc.createForRequest(tx, r.id, dto.workflowName, triggerFor(r.title), author);
      }
      return r.id;
    });
    return this.get(id);
  }

  async update(id: number, dto: UpdateRequestDto, author: string) {
    const { title, body, status } = dto;
    await this.db.transaction(async (tx) => {
      // το παλιο status το θελουμε για το ιστορικο (απο -> σε) και για το 404
      const [prev] = await tx.select({ status: customerRequests.status }).from(customerRequests).where(eq(customerRequests.id, id));
      if (!prev) throw new NotFoundException(`Request ${id} not found`);
      const statusChanged = status !== undefined && status !== prev.status;
      const fieldsChanged = title !== undefined || body !== undefined;
      if (!statusChanged && !fieldsChanged) return; // ιδιο status, τιποτα αλλο: δεν γραφουμε κενη αλλαγη
      const reason = dto.reason?.trim() || undefined;
      await tx.update(customerRequests)
        // βαζουμε στο set μονο οτι σταλθηκε
        .set({
          ...(title !== undefined ? { title: title.trim() } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(status !== undefined ? { status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(customerRequests.id, id));
      // η αλλαγη status ειναι δικη της εγγραφη, για να φαινεται στο ιστορικο ως "To-do → Done"
      // η αιτιολογια παει στην εγγραφη των πεδιων, η στο status αν αλλαξε μονο αυτο
      if (statusChanged) {
        await this.changes.log({
          entityType: 'CustomerRequest', entityId: id, action: `status ${prev.status} ${status}`, reason: fieldsChanged ? undefined : reason, author,
        }, tx);
      }
      if (fieldsChanged) await this.changes.log({ entityType: 'CustomerRequest', entityId: id, action: 'update', reason, author }, tx);
    });
    return this.get(id);
  }

  /** Σβήνει το αίτημα μαζί με το workflow του (cascade στη βάση). */
  async remove(id: number, author: string) {
    return this.db.transaction(async (tx) => {
      // δεν χρειαζεται να σβησουμε το workflow μονοι μας, το κανει η βαση με το onDelete cascade
      const [r] = await tx.delete(customerRequests).where(eq(customerRequests.id, id)).returning({ title: customerRequests.title });
      if (!r) throw new NotFoundException(`Request ${id} not found`);
      await this.changes.log({ entityType: 'CustomerRequest', entityId: id, action: `delete "${r.title}"`, author }, tx);
      return { deleted: id };
    });
  }

  async addWorkflow(id: number, dto: CreateRequestWorkflowDto, author: string) {
    const current = await this.get(id);
    // ενα αιτημα εχει το πολυ ενα workflow (υπαρχει και unique στην βαση για σιγουρια)
    if (current.workflow) throw new ConflictException('Request already has a workflow');
    await this.db.transaction((tx) => this.workflowsSvc.createForRequest(tx, id, dto.name, triggerFor(current.title), author));
    return this.get(id);
  }
}

// ---------- Controllers ----------
@ApiTags('customer requests') @ApiCookieAuth() @ApiSecurity('api-key')
// τα endpoints που ειναι κατω απο τον πελατη: /customers/1234567/requests
@Controller('customers/:customerNumber/requests')
export class CustomerRequestsController {
  constructor(private svc: RequestsService) {}

  @Get() @ApiOperation({ summary: 'Τα αιτήματα του πελάτη (νεότερα πρώτα)' })
  list(@Param('customerNumber') customerNumber: string) { return this.svc.list(customerNumber); }

  @Roles('admin', 'editor', 'sales') @Post() @ApiOperation({ summary: 'Νέο αίτημα — ο author μπαίνει αυτόματα· προαιρετικά και workflow' })
  create(@Param('customerNumber') customerNumber: string, @Body() dto: CreateRequestDto, @CurrentUser() p: Principal) {
    // ο sales καταχωρει μονο το αιτημα: παντα σε To-do και χωρις workflow (αυτα τα αποφασιζει ο editor)
    if (p.role === 'sales' && ((dto.status && dto.status !== 'todo') || dto.workflowName?.trim())) {
      throw new ForbiddenException('Sales can only create to-do requests without a workflow');
    }
    return this.svc.create(customerNumber, dto, authorOf(p));
  }
}

@ApiTags('customer requests') @ApiCookieAuth() @ApiSecurity('api-key')
// και τα endpoints για ενα συγκεκριμενο αιτημα με το id του: /customer-requests/5
@Controller('customer-requests')
export class RequestsController {
  constructor(private svc: RequestsService) {}

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }

  @Roles('admin', 'editor', 'sales') @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateRequestDto, @CurrentUser() p: Principal) {
    // ο sales αλλαζει μονο τα δικα του αιτηματα, και μονο τιτλο/κειμενο (οχι status)
    if (p.role === 'sales') {
      const current = await this.svc.get(id);
      if (current.author !== authorOf(p)) throw new ForbiddenException('Sales can only edit their own requests');
      if (dto.status !== undefined && dto.status !== current.status) throw new ForbiddenException('Sales cannot change the request status');
    }
    return this.svc.update(id, dto, authorOf(p));
  }

  @Roles('admin', 'editor') @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() p: Principal) { return this.svc.remove(id, authorOf(p)); }

  @Roles('admin', 'editor') @Post(':id/workflow') @ApiOperation({ summary: 'Workflow για το αίτημα (δεν μπαίνει στα Workflows του πελάτη)' })
  addWorkflow(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateRequestWorkflowDto, @CurrentUser() p: Principal) {
    return this.svc.addWorkflow(id, dto, authorOf(p));
  }
}

// WorkflowsModule στα imports για να μπορουμε να παρουμε το WorkflowsService (το κανει export)
@Module({ imports: [WorkflowsModule], controllers: [CustomerRequestsController, RequestsController], providers: [RequestsService] })
export class RequestsModule {}
