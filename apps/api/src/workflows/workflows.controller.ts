import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { ListQuery } from '../common/pagination';
import {
  CreateStepDto, CreateTransitionDto, CreateWorkflowDto, DeleteWorkflowDto, ImportWorkflowDto, PreviewImportDto, UpdateLayoutDto, UpdateStepDto,
  UpdateTransitionDto, UpdateWorkflowDto,
} from './workflows.dto';
import { WorkflowImportService } from './workflow-import.service';
import { WorkflowsService } from './workflows.service';

@ApiTags('workflows') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('workflows')
// ολα τα endpoints για τα workflows. τα GET τα βλεπουν ολοι, τα υπολοιπα μονο admin/editor
export class WorkflowsController {
  constructor(private svc: WorkflowsService, private imports: WorkflowImportService) {}

  // εισαγωγη απο markdown: πρωτα preview (δεν γραφει τιποτα), μετα import με το token του preview
  @Roles('admin', 'editor') @Post('import/preview') @HttpCode(200)
  @ApiOperation({ summary: 'Προεπισκόπηση εισαγωγής από markdown (χωρίς αποθήκευση)' })
  previewImport(@Body() dto: PreviewImportDto) { return this.imports.preview(dto); }

  @Roles('admin', 'editor') @Post('import') @ApiOperation({ summary: 'Νέο workflow ή ενημέρωση υπάρχοντος από markdown' })
  applyImport(@Body() dto: ImportWorkflowDto, @CurrentUser() p: Principal) { return this.imports.apply(dto, authorOf(p)); }

  @Get(':id/markdown') @ApiOperation({ summary: 'Εξαγωγή καταστάσεων, μεταβάσεων και ρόλων σε markdown' })
  markdown(@Param('id', ParseIntPipe) id: number) { return this.imports.export(id); }

  @Get() list(@Query() q: ListQuery) { return this.svc.list(q); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }

  // αυτο το χρησιμοποιει το διαγραμμα στο frontend (WorkflowDiagram.tsx)
  @Get(':id/graph') @ApiOperation({ summary: 'Βήματα, μεταβάσεις και rulesets/rules ανά βήμα (για τον γράφο)' })
  graph(@Param('id', ParseIntPipe) id: number) { return this.svc.graph(id); }

  // θεσεις βηματων στο διαγραμμα (μονο εμφανιση: χωρις reason, χωρις ιστορικο)
  @Roles('admin', 'editor') @Put(':id/layout') @ApiOperation({ summary: 'Αποθήκευση θέσεων βημάτων στο διάγραμμα' })
  setLayout(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateLayoutDto) { return this.svc.setLayout(id, dto); }

  @Roles('admin', 'editor') @Delete(':id/layout') @ApiOperation({ summary: 'Επαναφορά στην αυτόματη διάταξη' })
  resetLayout(@Param('id', ParseIntPipe) id: number) { return this.svc.resetLayout(id); }

  @Roles('admin', 'editor') @Post()
  create(@Body() dto: CreateWorkflowDto, @CurrentUser() p: Principal) { return this.svc.create(dto, authorOf(p)); }

  @Roles('admin', 'editor') @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateWorkflowDto, @CurrentUser() p: Principal) {
    return this.svc.update(id, dto, authorOf(p));
  }

  @Roles('admin', 'editor') @Delete(':id')
  @ApiOperation({ summary: 'Διαγραφή workflow (φεύγουν βήματα και μεταβάσεις· τα rulesets μένουν)' })
  remove(@Param('id', ParseIntPipe) id: number, @Body() dto: DeleteWorkflowDto, @CurrentUser() p: Principal) {
    return this.svc.remove(id, dto, authorOf(p));
  }

  // προσθετει βημα στο workflow
  @Roles('admin', 'editor') @Post(':id/steps')
  addStep(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateStepDto, @CurrentUser() p: Principal) {
    return this.svc.addStep(id, dto, authorOf(p));
  }

  @Roles('admin', 'editor') @Patch(':id/steps/:stepId') @ApiOperation({ summary: 'Αλλαγή βήματος (όνομα, σειρά, σημειώσεις)' })
  updateStep(
    @Param('id', ParseIntPipe) id: number,
    @Param('stepId', ParseIntPipe) stepId: number,
    @Body() dto: UpdateStepDto,
    @CurrentUser() p: Principal,
  ) {
    return this.svc.updateStep(id, stepId, dto, authorOf(p));
  }

  @Roles('admin', 'editor') @Delete(':id/steps/:stepId')
  @ApiOperation({ summary: 'Διαγραφή βήματος (φεύγουν και οι μεταβάσεις του· τα rulesets μένουν)' })
  removeStep(@Param('id', ParseIntPipe) id: number, @Param('stepId', ParseIntPipe) stepId: number, @CurrentUser() p: Principal) {
    return this.svc.removeStep(id, stepId, authorOf(p));
  }

  // προσθετει βελακι απο ενα βημα σε αλλο
  @Roles('admin', 'editor') @Post(':id/transitions')
  addTransition(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateTransitionDto, @CurrentUser() p: Principal) {
    return this.svc.addTransition(id, dto, authorOf(p));
  }

  @Roles('admin', 'editor') @Patch(':id/transitions/:transitionId') @ApiOperation({ summary: 'Αλλαγή ρόλων μετάβασης' })
  updateTransition(
    @Param('id', ParseIntPipe) id: number,
    @Param('transitionId', ParseIntPipe) transitionId: number,
    @Body() dto: UpdateTransitionDto,
    @CurrentUser() p: Principal,
  ) {
    return this.svc.updateTransition(id, transitionId, dto, authorOf(p));
  }
}

// GET /workflow-steps?customerIds=3&search=τελ — οι workflow statuses για επιλογή σε ruleset
@ApiTags('workflows') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('workflow-steps')
export class WorkflowStepsController {
  constructor(private svc: WorkflowsService) {}
  @Get() @ApiOperation({ summary: 'Βήματα (statuses) των workflows ενός ή περισσότερων πελατών' })
  search(@Query() q: ListQuery) { return this.svc.searchSteps(q); }
}
