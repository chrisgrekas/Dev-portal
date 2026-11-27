import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { MAX } from '../common/limits';

export class CreateWorkflowDto {
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiProperty({ description: 'Πότε ενεργοποιείται αυτό το workflow', example: 'Φάκελος χωρίς deeplink' })
  @IsString() @MaxLength(MAX.text) @IsNotEmpty() trigger: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() environmentId?: number;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional() @IsOptional() @IsObject() extra?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) reason?: string;
}

export class UpdateWorkflowDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) @IsNotEmpty() trigger?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() environmentId?: number;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional() @IsOptional() @IsObject() extra?: Record<string, unknown>;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

export class CreateStepDto {
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() order?: number;
  @ApiPropertyOptional({ description: 'Σημειώσεις: πώς αλλάζει η κατάσταση, τι καλείται κ.λπ.' })
  @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
}

export class UpdateStepDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() order?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

export class CreateTransitionDto {
  @ApiProperty() @IsInt() fromStepId: number;
  @ApiProperty() @IsInt() toStepId: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) label?: string;
}
