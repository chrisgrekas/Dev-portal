import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX } from '../common/limits';
import { STEP_COLORS, STEP_SHAPES } from '../db/schema';

type StepShape = (typeof STEP_SHAPES)[number];
type StepColor = (typeof STEP_COLORS)[number];

// τι στελνεις για να φτιαξεις workflow. το trigger ειναι υποχρεωτικο (το ζητησαν για να ξερουμε ποτε τρεχει)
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

// στο update ολα ειναι προαιρετικα εκτος απο το reason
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
  // αν δεν δωσεις σειρα μπαινει 0
  @ApiPropertyOptional() @IsOptional() @IsInt() order?: number;
  @ApiPropertyOptional({ description: 'Σημειώσεις: πώς αλλάζει η κατάσταση, τι καλείται κ.λπ.' })
  @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional({ enum: STEP_SHAPES, nullable: true, description: 'null = αυτόματα από τις μεταβάσεις' })
  @IsOptional() @IsIn(STEP_SHAPES) shape?: StepShape | null;
  @ApiPropertyOptional({ enum: STEP_COLORS, nullable: true, description: 'null = προεπιλογή (μπλε)' })
  @IsOptional() @IsIn(STEP_COLORS) color?: StepColor | null;
}

export class UpdateStepDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() order?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  // σχημα/χρωμα ειναι μονο εμφανιση: δεν θελουν reason ουτε γραφονται στο ιστορικο
  @ApiPropertyOptional({ enum: STEP_SHAPES, nullable: true }) @IsOptional() @IsIn(STEP_SHAPES) shape?: StepShape | null;
  @ApiPropertyOptional({ enum: STEP_COLORS, nullable: true }) @IsOptional() @IsIn(STEP_COLORS) color?: StepColor | null;
  @ApiPropertyOptional({ description: 'Υποχρεωτικό όταν αλλάζει όνομα, σειρά ή σημειώσεις' })
  @ValidateIf((o: UpdateStepDto) => o.name !== undefined || o.order !== undefined || o.description !== undefined || o.reason !== undefined
    || (o.shape === undefined && o.color === undefined))
  @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason?: string;
}

// θεσεις βηματων στο διαγραμμα (μετακινηση με το ποντικι)
export class StepPositionDto {
  @ApiProperty() @IsInt() stepId: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100000) x: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100000) y: number;
}
export class UpdateLayoutDto {
  @ApiProperty({ type: [StepPositionDto] }) @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => StepPositionDto)
  positions: StepPositionDto[];
}

// τα ids των βηματων πρεπει να ειναι του ιδιου workflow, αυτο το ελεγχει το service
export class CreateTransitionDto {
  @ApiProperty() @IsInt() fromStepId: number;
  @ApiProperty() @IsInt() toStepId: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) label?: string;
}
