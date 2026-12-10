import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min,
  ValidateIf, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX } from '../common/limits';
import { STEP_COLORS, STEP_SHAPES } from '../db/schema';
import { MAX_ROLE_LENGTH, MAX_ROLES } from './workflow-markdown';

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

export class DeleteWorkflowDto {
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

// ρολοι του myClaim σε μια μεταβαση. χωρις κομμα, γιατι με κομμα χωριζονται στο markdown
const IsRoles = () => (target: object, key: string) => {
  IsArray()(target, key);
  ArrayMaxSize(MAX_ROLES)(target, key);
  IsString({ each: true })(target, key);
  MaxLength(MAX_ROLE_LENGTH, { each: true })(target, key);
  Matches(/^[^,]*[^,\s][^,]*$/, { each: true, message: 'each role must be non-empty text without commas' })(target, key);
};

// τα ids των βηματων πρεπει να ειναι του ιδιου workflow, αυτο το ελεγχει το service
export class CreateTransitionDto {
  @ApiProperty() @IsInt() fromStepId: number;
  @ApiProperty() @IsInt() toStepId: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) label?: string;
  @ApiPropertyOptional({ type: [String], description: 'Ρόλοι του myClaim που μπορούν να δώσουν την επόμενη κατάσταση' })
  @IsOptional() @IsRoles() roles?: string[];
}

export class UpdateTransitionDto {
  @ApiProperty({ type: [String], description: 'Ρόλοι του myClaim ([] = κανένας ορισμένος)' }) @IsRoles() roles: string[];
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

// ---------- Εισαγωγή από markdown (μορφή: βλ. workflow-markdown.ts) ----------
export class PreviewImportDto {
  @ApiProperty() @IsString() @MaxLength(MAX.description) @IsNotEmpty() markdown: string;
  @ApiPropertyOptional({ description: 'Υπάρχον workflow για ενημέρωση· χωρίς αυτό φτιάχνεται νέο' })
  @IsOptional() @IsInt() @Min(1) workflowId?: number;
}
export class ImportWorkflowDto extends PreviewImportDto {
  @ApiPropertyOptional({ description: 'Το token της προεπισκόπησης — υποχρεωτικό στην ενημέρωση' })
  @ValidateIf((o: ImportWorkflowDto) => o.workflowId != null || o.token != null) @IsString() @MaxLength(64) token?: string;
  @ApiPropertyOptional({ default: false, description: 'Σβήνει καταστάσεις και μεταβάσεις που λείπουν από το αρχείο' })
  @IsOptional() @IsBoolean() deleteMissing?: boolean;
  @ApiPropertyOptional({ type: [Number], description: 'Μόνο για νέο workflow' })
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional({ description: 'Μόνο για νέο workflow' }) @IsOptional() @IsInt() environmentId?: number;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
