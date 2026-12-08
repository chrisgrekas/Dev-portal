import { Module } from '@nestjs/common';
import { WorkflowsController, WorkflowStepsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';
import { WorkflowImportService } from './workflow-import.service';

// Το WorkflowsService το χρησιμοποιεί και το module των αιτημάτων πελάτη.
@Module({ controllers: [WorkflowsController, WorkflowStepsController], providers: [WorkflowsService, WorkflowImportService], exports: [WorkflowsService] })
export class WorkflowsModule {}
