import { Module } from '@nestjs/common';
import { WorkflowsController, WorkflowStepsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';

// Το WorkflowsService το χρησιμοποιεί και το module των αιτημάτων πελάτη.
@Module({ controllers: [WorkflowsController, WorkflowStepsController], providers: [WorkflowsService], exports: [WorkflowsService] })
export class WorkflowsModule {}
