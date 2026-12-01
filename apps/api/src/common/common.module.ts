import { Global, Module } from '@nestjs/common';
import { ChangeLogService } from './changelog.service';
import { ChangeLogController } from './changelog.controller';

// @Global σημαινει οτι το ChangeLogService το βλεπουν ολα τα modules χωρις να το κανουν import
@Global()
@Module({ providers: [ChangeLogService], controllers: [ChangeLogController], exports: [ChangeLogService] })
export class CommonModule {}
