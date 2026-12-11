import { Controller, Get, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiSecurity, ApiTags, ApiCookieAuth } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min, MaxLength } from 'class-validator';
import { CurrentUser, Principal } from '../auth/auth.decorators';
import { ChangeLogService } from './changelog.service';
import { MAX } from './limits';

// τα φιλτρα που μπορεις να βαλεις στο GET /changelog
// ο @Type(() => Number) χρειαζεται γιατι απο το query ολα ερχονται σαν string
class ChangeLogQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) entityType?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() entityId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 50;
}

@ApiTags('changelog') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('changelog')
export class ChangeLogController {
  constructor(private svc: ChangeLogService) {}

  // GET /api/v1/changelog?entityType=Rule&entityId=5 φερνει το ιστορικο ενος rule
  @Get()
  list(@Query() q: ChangeLogQuery, @CurrentUser() p: Principal) {
    return this.svc.list(q, p.role === 'admin');
  }
}
