// Wiki: άρθρα (markdown). Τα πεδία myClaim / weDAT ζουν μέσα σε κάθε άρθρο (επικολλημένο κείμενο).
// Όπως παντού: κάθε αλλαγή γράφεται στο ιστορικό, και οι αλλαγές θέλουν αιτιολογία.
import {
  BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseIntPipe,
  Patch, Post, Query,
} from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { rules, wikiArticleRules, wikiArticles } from '../db/schema';
import { ChangeLogService } from '../common/changelog.service';
import { ListQuery, offset } from '../common/pagination';
import { authorOf, CurrentUser, Principal, Roles } from '../auth/auth.decorators';
import { MAX } from '../common/limits';

// οι κατηγοριες των αρθρων: οδηγοι, γενικα, rules
const CATEGORIES = ['guide', 'general', 'rules'] as const;
type Category = (typeof CATEGORIES)[number];

/** Κενό ή μόνο κενά → null (ώστε η ενότητα να μην εμφανίζεται). Κρατάμε το κείμενο αυτούσιο αλλιώς. */
// το replace κοβει μονο τα κενα στο τελος, γιατι στην αρχη μπορει να ειναι σημαντικα (π.χ. εσοχες)
const blankToNull = (v?: string) => (v === undefined || v.trim() === '' ? null : v.replace(/\s+$/, ''));

// ---------- DTOs ----------
// κανει extend το ListQuery και προσθετει και φιλτρο κατηγοριας
class ArticleQuery extends ListQuery {
  @ApiPropertyOptional({ enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES) category?: Category;
}
class CreateArticleDto {
  @ApiProperty() @IsString() @MaxLength(MAX.short) @IsNotEmpty() title: string;
  @ApiProperty({ enum: CATEGORIES }) @IsIn(CATEGORIES) category: Category;
  @ApiProperty({ description: 'Markdown' }) @IsString() @MaxLength(MAX.long) body: string;
  @ApiPropertyOptional({ type: [Number], description: 'Σχετικά rules (με σειρά)' })
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) ruleIds?: number[];
  @ApiPropertyOptional({ description: 'Πεδία myClaim, όπως επικολλώνται (ελεύθερο κείμενο). Κενό → αφαιρείται.' })
  @IsOptional() @IsString() @MaxLength(MAX.long) myclaimFields?: string;
  @ApiPropertyOptional({ description: 'Πεδία weDAT, όπως επικολλώνται (ελεύθερο κείμενο). Κενό → αφαιρείται.' })
  @IsOptional() @IsString() @MaxLength(MAX.long) wedatFields?: string;
}
class UpdateArticleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.short) @IsNotEmpty() title?: string;
  @ApiPropertyOptional({ enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES) category?: Category;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(MAX.long) body?: string;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) ruleIds?: number[];
  @ApiPropertyOptional({ description: 'Πεδία myClaim, όπως επικολλώνται (ελεύθερο κείμενο). Κενό → αφαιρείται.' })
  @IsOptional() @IsString() @MaxLength(MAX.long) myclaimFields?: string;
  @ApiPropertyOptional({ description: 'Πεδία weDAT, όπως επικολλώνται (ελεύθερο κείμενο). Κενό → αφαιρείται.' })
  @IsOptional() @IsString() @MaxLength(MAX.long) wedatFields?: string;
  @ApiProperty() @IsString() @MaxLength(MAX.text) @IsNotEmpty() reason: string;
}

// ---------- Service ----------
@Injectable()
export class WikiService {
  constructor(@InjectDb() private db: DB, private changes: ChangeLogService) {}

  /** Η αναζήτηση ψάχνει σε τίτλο, κείμενο και στα επικολλημένα πεδία myClaim / weDAT. */
  async listArticles(q: ArticleQuery) {
    // αν δεν υπαρχει search το like βγαινει '%undefined%' αλλα δεν πειραζει γιατι τοτε δεν το χρησιμοποιουμε
    const like = `%${q.search}%`;
    const where = and(
      q.category ? eq(wikiArticles.category, q.category) : undefined,
      q.search
        ? or(
          ilike(wikiArticles.title, like), ilike(wikiArticles.body, like),
          ilike(wikiArticles.myclaimFields, like), ilike(wikiArticles.wedatFields, like),
        )
        : undefined,
    );
    const items = await this.db
      .select({
        id: wikiArticles.id, title: wikiArticles.title, category: wikiArticles.category, updatedAt: wikiArticles.updatedAt,
        // για την λιστα δεν φερνουμε ολο το κειμενο, μονο τους πρωτους 240 χαρακτηρες
        excerpt: sql<string>`left(${wikiArticles.body}, 240)`,
      })
      .from(wikiArticles).where(where)
      .orderBy(wikiArticles.category, wikiArticles.title)
      .limit(q.pageSize).offset(offset(q));
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(wikiArticles).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }

  /** Το άρθρο μαζί με τα απαιτούμενα rules (με σειρά). */
  async getArticle(id: number) {
    const [a] = await this.db.select().from(wikiArticles).where(eq(wikiArticles.id, id));
    if (!a) throw new NotFoundException(`Article ${id} not found`);
    // τα rules που αφορουν το αρθρο, με την σειρα που τα εβαλε ο χρηστης
    const relatedRules = await this.db.select({ id: rules.id, name: rules.name, description: rules.description })
      .from(wikiArticleRules).innerJoin(rules, eq(rules.id, wikiArticleRules.ruleId))
      .where(and(eq(wikiArticleRules.articleId, id), isNull(rules.archivedAt))).orderBy(asc(wikiArticleRules.order));
    return { ...a, rules: relatedRules };
  }

  /** 400 αντί για σφάλμα βάσης όταν δοθεί rule id που δεν υπάρχει. */
  private async ensureRulesExist(ids?: number[]) {
    if (!ids?.length) return;
    const found = await this.db.select({ id: rules.id }).from(rules).where(inArray(rules.id, ids));
    if (found.length !== ids.length) throw new BadRequestException('Unknown rule id(s)');
  }

  // ιδιο με το setRules στα rulesets, σβηνει ολα και τα ξαναβαζει με την νεα σειρα
  // τα αρχειοθετημένα rules δεν τα βλέπει η φόρμα: μένουν στο τέλος για να γυρίσουν με την επαναφορά
  private async setRules(tx: Pick<DB, 'insert' | 'delete' | 'select'>, id: number, ruleIds?: number[]) {
    if (ruleIds === undefined) return;
    const archived = (await tx.select({ id: wikiArticleRules.ruleId }).from(wikiArticleRules).innerJoin(rules, eq(rules.id, wikiArticleRules.ruleId))
      .where(and(eq(wikiArticleRules.articleId, id), isNotNull(rules.archivedAt))).orderBy(asc(wikiArticleRules.order)))
      .map((r) => r.id).filter((r) => !ruleIds.includes(r));
    await tx.delete(wikiArticleRules).where(eq(wikiArticleRules.articleId, id));
    const all = [...ruleIds, ...archived];
    if (all.length) await tx.insert(wikiArticleRules).values(all.map((ruleId, order) => ({ articleId: id, ruleId, order })));
  }

  async createArticle(dto: CreateArticleDto, author: string) {
    // τον ελεγχο τον κανουμε πριν το transaction για να μην ανοιγουμε transaction αδικα
    await this.ensureRulesExist(dto.ruleIds);
    const id = await this.db.transaction(async (tx) => {
      const [a] = await tx.insert(wikiArticles).values({
        title: dto.title.trim(), category: dto.category, body: dto.body,
        myclaimFields: blankToNull(dto.myclaimFields), wedatFields: blankToNull(dto.wedatFields),
      }).returning();
      await this.setRules(tx, a.id, dto.ruleIds);
      await this.changes.log({ entityType: 'WikiArticle', entityId: a.id, action: 'create', author }, tx);
      return a.id;
    });
    return this.getArticle(id);
  }

  async updateArticle(id: number, dto: UpdateArticleDto, author: string) {
    await this.ensureRulesExist(dto.ruleIds);
    await this.db.transaction(async (tx) => {
      // τα myclaimFields/wedatFields τα περναμε απο το blankToNull μονο αν σταλθηκαν
      const { reason, ruleIds, myclaimFields, wedatFields, ...rest } = dto;
      const fields = {
        ...rest,
        ...(myclaimFields !== undefined ? { myclaimFields: blankToNull(myclaimFields) } : {}),
        ...(wedatFields !== undefined ? { wedatFields: blankToNull(wedatFields) } : {}),
      };
      const [a] = await tx.update(wikiArticles).set({ ...fields, updatedAt: new Date() }).where(eq(wikiArticles.id, id)).returning();
      if (!a) throw new NotFoundException(`Article ${id} not found`);
      await this.setRules(tx, id, ruleIds);
      await this.changes.log({ entityType: 'WikiArticle', entityId: id, action: 'update', reason, author }, tx);
    });
    return this.getArticle(id);
  }

  async deleteArticle(id: number, author: string) {
    return this.db.transaction(async (tx) => {
      const [a] = await tx.delete(wikiArticles).where(eq(wikiArticles.id, id)).returning({ title: wikiArticles.title });
      if (!a) throw new NotFoundException(`Article ${id} not found`);
      await this.changes.log({ entityType: 'WikiArticle', entityId: id, action: `delete "${a.title}"`, author }, tx);
      return { deleted: id };
    });
  }

  /** Για το sidebar του wiki: όλοι οι τίτλοι άρθρων και οι πρόσφατες αλλαγές. */
  async summary() {
    const articles = await this.db
      .select({ id: wikiArticles.id, title: wikiArticles.title, category: wikiArticles.category, updatedAt: wikiArticles.updatedAt })
      .from(wikiArticles).orderBy(wikiArticles.title);
    // τα 6 πιο προσφατα. το [...articles] κανει αντιγραφο για να μην χαλασει η αλφαβητικη σειρα του αλλου
    const recent = [...articles].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 6);
    return { articles, recent };
  }
}

// ---------- Controllers ----------
@ApiTags('wiki') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('wiki')
// ξεχωριστος controller για το /wiki/summary γιατι ειναι σε αλλο path απο τα αρθρα (/wiki/articles)
export class WikiSummaryController {
  constructor(private svc: WikiService) {}
  @Get('summary') summary() { return this.svc.summary(); }
}

@ApiTags('wiki') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('wiki/articles')
export class WikiArticlesController {
  constructor(private svc: WikiService) {}
  @Get() list(@Query() q: ArticleQuery) { return this.svc.listArticles(q); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.getArticle(id); }
  @Roles('admin', 'editor') @Post()
  create(@Body() dto: CreateArticleDto, @CurrentUser() p: Principal) { return this.svc.createArticle(dto, authorOf(p)); }
  @Roles('admin', 'editor') @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateArticleDto, @CurrentUser() p: Principal) {
    return this.svc.updateArticle(id, dto, authorOf(p));
  }
  @Roles('admin', 'editor') @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() p: Principal) { return this.svc.deleteArticle(id, authorOf(p)); }
}

@Module({ controllers: [WikiSummaryController, WikiArticlesController], providers: [WikiService] })
export class WikiModule {}
