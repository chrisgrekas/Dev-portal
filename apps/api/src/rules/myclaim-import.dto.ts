import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { MAX } from '../common/limits';

// έρχονται ως multipart (μαζί με το αρχείο), οπότε όλα είναι κείμενο
const IDS = /^(\d{1,20}(,\d{1,20}){0,999})?$/;

export class PreviewMyclaimDto {
  @ApiProperty({ example: '1234567' }) @Matches(/^\d{7}$/, { message: 'customerNumber must be exactly 7 digits' }) customerNumber: string;
  @ApiPropertyOptional({ example: '5521:12,100:new', description: 'Σε ποιο workflow του πελάτη πάει κάθε workflow του myClaim (id ή new)' })
  @IsOptional() @Matches(/^(\d{1,20}:(\d{1,10}|new)(,\d{1,20}:(\d{1,10}|new)){0,999})?$/) workflowTargets?: string;
  @ApiPropertyOptional({ example: '5521', description: 'myClaim ids των workflows που θα περάσουν (χωρίς = όλα, μόνο στην προεπισκόπηση)' })
  @IsOptional() @Matches(IDS) selectedWorkflows?: string;
}

export class ApplyMyclaimDto extends PreviewMyclaimDto {
  @ApiProperty({ description: 'Από την προεπισκόπηση' }) @IsString() @MaxLength(64) @IsNotEmpty() token: string;
  @ApiProperty({ example: '101,102', description: 'myClaim ids των rules που θα περάσουν' }) @Matches(IDS) selected: string;
  @ApiPropertyOptional({ example: '201', description: 'myClaim ids των rulesets που θα περάσουν' }) @IsOptional() @Matches(IDS) selectedRulesets?: string;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
