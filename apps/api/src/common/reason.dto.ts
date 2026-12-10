import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { MAX } from './limits';

/** Μόνο αιτιολογία: για αρχειοθέτηση / επαναφορά. */
export class ReasonDto {
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}
