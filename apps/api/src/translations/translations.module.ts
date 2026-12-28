import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { and, asc, eq } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { TRANSLATION_LANGS, translations } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';

const MAX_TEXT = 1_000;
// χωρίς χαρακτήρες ελέγχου (ο NUL δεν αποθηκεύεται στην Postgres)
const PLAIN = /^[^\u0000-\u001f]*$/;

class TranslationKeyDto {
  @ApiProperty({ enum: TRANSLATION_LANGS }) @IsIn(TRANSLATION_LANGS) lang: (typeof TRANSLATION_LANGS)[number];
  @ApiProperty({ description: 'Το ελληνικό κείμενο όπως είναι στον κώδικα του portal' })
  @IsString() @IsNotEmpty() @MaxLength(MAX.short) @Matches(PLAIN) key: string;
}
class SetTranslationDto extends TranslationKeyDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(MAX_TEXT) @Matches(PLAIN) text: string;
}

/** Οι μεταβλητές {x} ενός κειμένου, ταξινομημένες. */
const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join(' ');

/**
 * Μεταφράσεις των κειμένων του portal που έγραψαν χρήστες με δεξί κλικ. Υπερισχύουν όσων έχει ο κώδικας του web.
 * Ο server δεν ξέρει ποια κείμενα υπάρχουν στο web· κλειδί που δεν χρησιμοποιείται απλώς δεν εμφανίζεται πουθενά.
 */
@Injectable()
export class TranslationsService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  list() {
    return this.db.select({ lang: translations.lang, key: translations.key, text: translations.text })
      .from(translations).orderBy(asc(translations.lang), asc(translations.key));
  }

  async set(dto: SetTranslationDto, author: string) {
    const text = dto.text.trim();
    if (!text) throw new BadRequestException('Η μετάφραση είναι κενή.');
    const need = placeholders(dto.key);
    if (placeholders(text) !== need) {
      throw new BadRequestException(need ? `Η μετάφραση πρέπει να έχει ακριβώς τα: ${need}` : 'Η μετάφραση δεν πρέπει να έχει {…}.');
    }
    return this.db.transaction(async (tx) => {
      const where = and(eq(translations.lang, dto.lang), eq(translations.key, dto.key));
      const [old] = await tx.select().from(translations).where(where);
      const [row] = await tx.insert(translations).values({ lang: dto.lang, key: dto.key, text, author })
        .onConflictDoUpdate({ target: [translations.lang, translations.key], set: { text, author, updatedAt: new Date() } }).returning();
      if (old?.text !== text) {
        await this.changes.log({
          entityType: 'Translation', entityId: row.id, action: old ? 'update' : 'create', author,
          reason: `${dto.lang} · «${dto.key}»: ${old ? `«${old.text}» → ` : ''}«${text}»`,
        }, tx);
      }
      return { lang: row.lang, key: row.key, text: row.text };
    });
  }

  /** Σβήνει τη μετάφραση του χρήστη: ισχύει ξανά αυτή του κώδικα (ή τα ελληνικά). */
  async remove(q: TranslationKeyDto, author: string) {
    await this.db.transaction(async (tx) => {
      const [old] = await tx.delete(translations).where(and(eq(translations.lang, q.lang), eq(translations.key, q.key))).returning();
      if (!old) throw new NotFoundException('Translation not found');
      await this.changes.log({ entityType: 'Translation', entityId: old.id, action: 'delete', author, reason: `${old.lang} · «${old.key}»: «${old.text}»` }, tx);
    });
  }
}

@ApiTags('translations') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('translations')
export class TranslationsController {
  constructor(private svc: TranslationsService) {}
  @Get() list() { return this.svc.list(); }
  @Roles('admin', 'editor') @Put()
  set(@Body() dto: SetTranslationDto, @CurrentUser() p: Principal) { return this.svc.set(dto, authorOf(p)); }
  @Roles('admin', 'editor') @Delete() @HttpCode(204)
  remove(@Query() q: TranslationKeyDto, @CurrentUser() p: Principal) { return this.svc.remove(q, authorOf(p)); }
}

@Module({ controllers: [TranslationsController], providers: [TranslationsService] })
export class TranslationsModule {}
