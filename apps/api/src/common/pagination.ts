import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, Min, MaxLength } from 'class-validator';
import { MAX } from './limits';

// Κοινά query params για όλες τις λίστες: σελίδα, μέγεθος, αναζήτηση, φίλτρα
// αυτη η κλαση την κανουν extend τα query DTOs των λιστων (rules, workflows κτλ)
export class ListQuery {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize: number = 20;

  @ApiPropertyOptional({ description: 'Αναζήτηση σε όνομα/περιγραφή' }) @IsOptional() @IsString() @MaxLength(MAX.short)
  search?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  customerId?: number;

  @ApiPropertyOptional({ description: 'Πολλοί πελάτες, χωρισμένοι με κόμμα (π.χ. 1,4) — αρκεί να ανήκει σε έναν' })
  // ?customerIds=1,4 → [1, 4]
  @IsOptional() @Transform(({ value }) => String(value).split(',').filter(Boolean).map(Number)) @IsArray() @IsInt({ each: true })
  customerIds?: number[];

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  environmentId?: number;

  @ApiPropertyOptional({ description: 'Μόνο όσα δεν ανήκουν σε κανέναν πελάτη (rules, workflows, rulesets)' })
  // απο το query ερχεται σαν string 'true' οποτε το μετατρεπουμε σε κανονικο boolean
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  withoutCustomer?: boolean;

  @ApiPropertyOptional({ description: 'Μόνο τα αρχειοθετημένα (rules, rulesets)· χωρίς αυτό, μόνο τα ενεργά' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  archived?: boolean;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

// π.χ. σελιδα 3 με pageSize 20 => προσπερναμε τις πρωτες 40 εγγραφες
export const offset = (q: ListQuery) => (q.page - 1) * q.pageSize;
