import { Module } from '@nestjs/common';
import { MyclaimImportController } from './myclaim-import.controller';
import { MyclaimImportService } from './myclaim-import.service';
import { RulesController } from './rules.controller';
import { RulesService } from './rules.service';

// το exports ειναι για να μπορουν να χρησιμοποιησουν και αλλα modules το RulesService
@Module({ controllers: [RulesController, MyclaimImportController], providers: [RulesService, MyclaimImportService], exports: [RulesService] })
export class RulesModule {}
