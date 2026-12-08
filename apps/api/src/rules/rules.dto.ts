import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, ValidateNested,
} from 'class-validator';
import { ACTION_LAYOUTS, ActionLayout, RULE_BRANCHES, RuleBranch } from '../db/schema';
import { MAX } from '../common/limits';

/** Μία ενέργεια (Action Card). Τα πεδία που χρησιμοποιούνται εξαρτώνται από το layout. */
// ολα τα πεδια εκτος απο id, layout ειναι προαιρετικα γιατι καθε layout θελει αλλα
export class RuleActionDto {
  @ApiProperty({ description: 'Σταθερό id από τον client (για diff ανά ενέργεια)' })
  @IsString() @IsNotEmpty() @MaxLength(64) id: string;
  @ApiPropertyOptional({ enum: RULE_BRANCHES, default: 'pass', description: 'pass = όταν καλύπτονται τα κριτήρια, fail = όταν όχι' })
  @IsOptional() @IsIn(RULE_BRANCHES) branch?: RuleBranch;
  @ApiPropertyOptional({ example: 'Call Up URL', description: 'Προαιρετικό μόνο αν υπάρχει description (τότε layout = text)' })
  @IsOptional() @IsString() @MaxLength(80) typeName?: string;
  @ApiPropertyOptional({ description: 'Τι κάνει η ενέργεια, σε ελεύθερο κείμενο' })
  @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiProperty({ enum: ACTION_LAYOUTS }) @IsIn(ACTION_LAYOUTS) layout: ActionLayout;
  @ApiPropertyOptional({ example: 'Generate Token' }) @IsOptional() @IsString() @MaxLength(MAX.short) title?: string;
  // http
  @ApiPropertyOptional({ example: 'POST JSON' }) @IsOptional() @IsString() @MaxLength(MAX.short) method?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.url) url?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) headers?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) request?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) response?: string;
  // code | text
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) content?: string;
  // rule_ref (το όνομα το συμπληρώνει ο server)
  @ApiPropertyOptional() @IsOptional() @IsInt() targetRuleId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) targetRuleName?: string;
  // status
  @ApiPropertyOptional({ example: 'Deeplink Completed' }) @IsOptional() @IsString() @MaxLength(MAX.short) statusName?: string;
  @ApiPropertyOptional({ example: 'Αν vehicle_selected = YES' }) @IsOptional() @IsString() @MaxLength(MAX.text) conditionNote?: string;
}

/** Κοινά πεδία περιεχομένου μιας έκδοσης: κώδικας και/ή δομημένες ενέργειες. */
class VersionContent {
  @ApiPropertyOptional({ description: 'Ελεύθερος κώδικας (προαιρετικός όταν υπάρχουν actions)' })
  @IsOptional() @IsString() @MaxLength(MAX.long) code?: string;
  @ApiPropertyOptional({ example: 'Status = Deeplink Completed' }) @IsOptional() @IsString() @MaxLength(MAX.text) triggerCondition?: string;
  @ApiPropertyOptional({
    type: [RuleActionDto],
    description: 'Ενέργειες με σειρά εκτέλεσης μέσα σε κάθε κλάδο (branch pass/fail). Αποθηκεύονται πρώτα τα pass, μετά τα fail.',
  })
  // το @ValidateNested μαζι με το @Type χρειαζονται και τα δυο, αλιως δεν ελεγχει τα αντικειμενα μεσα στον πινακα
  // (αυτο δεν το ηξερα και περναγαν τα παντα)
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RuleActionDto)
  actions?: RuleActionDto[];
}

// το extends VersionContent σημαινει οτι οταν φτιαχνεις rule μπορεις να δωσεις και κωδικα για την εκδοση 1
export class CreateRuleDto extends VersionContent {
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional({ description: 'ID του rule μέσα στο myClaim (για μελλοντικό sync)' })
  @IsOptional() @IsString() @MaxLength(MAX.short) myclaimId?: string;
  @ApiPropertyOptional({ default: 'Αρχική καταχώρηση' }) @IsOptional() @IsString() @MaxLength(MAX.text) reason?: string;
  // το ArrayUnique δεν σε αφηνει να στειλεις τον ιδιο πελατη δυο φορες
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) environmentIds?: number[];
  @ApiPropertyOptional() @IsOptional() @IsObject() extra?: Record<string, unknown>;
}

/** Αλλαγή μεταδεδομένων (όχι κώδικα). Ο κώδικας αλλάζει μόνο με νέα έκδοση. */
export class UpdateRuleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.text) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) myclaimId?: string;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) customerIds?: number[];
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) environmentIds?: number[];
  @ApiPropertyOptional() @IsOptional() @IsObject() extra?: Record<string, unknown>;
  // το reason ειναι υποχρεωτικο σε καθε αλλαγη, για να ξερουμε γιατι εγινε
  @ApiProperty({ description: 'Γιατί έγινε η αλλαγή' }) @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

/** Αντιγραφή rule ή ruleset με νέο όνομα. */
export class CopyDto {
  @ApiProperty({ example: 'Deeplink Atlantiki (αντίγραφο)' }) @IsString() @MaxLength(MAX.short) @IsNotEmpty() name: string;
}

// για καινουργια εκδοση το reason ειναι παλι υποχρεωτικο
export class CreateVersionDto extends VersionContent {
  @ApiProperty({ example: 'Διόρθωση ελέγχου VIN για παλιά οχήματα' }) @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
