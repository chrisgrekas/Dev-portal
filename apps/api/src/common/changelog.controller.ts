import { Controller, Get, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiSecurity, ApiTags, ApiCookieAuth } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min, MaxLength } from 'class-validator';
import { ChangeLogService } from './changelog.service';
import { MAX } from './limits';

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

  @Get()
  list(@Query() q: ChangeLogQuery) {
    return this.svc.list(q);
  }
}
