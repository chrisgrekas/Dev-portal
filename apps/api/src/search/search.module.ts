// Global Spotlight (⌘K): μία κλήση, αποτελέσματα από πελάτες, rulesets, rules (με τη διαδρομή τους) και άρθρα wiki
// (τα άρθρα βρίσκονται και από τα επικολλημένα πεδία myClaim / weDAT τους).
import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { and, desc, eq, exists, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import {
  CUSTOMER_NUMBER_RE, customerRequests, customers, ruleCustomers, rules, rulesetCustomers, rulesetRules, rulesets, rulesetSteps,
  wikiArticles, workflowCustomers, workflows, workflowSteps,
} from '../db/schema';

// το q ειναι αυτο που γραφει ο χρηστης στο Spotlight
class SearchQuery {
  @ApiProperty({ example: '9000001' }) @IsString() @IsNotEmpty() @MaxLength(200) q: string;
  @ApiPropertyOptional({ example: '9000001', description: 'Ο ανοιχτός πελάτης: προηγείται η δική του διαδρομή' })
  @IsOptional() @Matches(CUSTOMER_NUMBER_RE) customer?: string;
}

// Αναζήτηση χωρίς τόνους και κεφαλαία/πεζά: «ΤΙΜΟΛΟΓΙΑ» = «Τιμολόγια». Ίδιος πίνακας σε JS και SQL, ώστε να συμφωνούν.
// Έχει και τα ελληνικά κεφαλαία, γιατί το lower() της Postgres δεν τα αλλάζει σε κάθε locale.
const FOLD_FROM = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΆΈΉΊΌΎΏΪΫάέήίόύώϊϋΐΰςÄÖÜäöü';
const FOLD_TO = 'αβγδεζηθικλμνξοπρστυφχψωαεηιουωιυαεηιουωιυιυσaouaou';
const FOLD = new Map([...FOLD_FROM].map((c, i) => [c, FOLD_TO[i]]));
const fold = (s: string) => [...s.normalize('NFC')].map((c) => FOLD.get(c) ?? c).join('').toLowerCase();
const folded = (col: AnyPgColumn) => sql`lower(translate(${col}, ${FOLD_FROM}, ${FOLD_TO}))`;

const LIMIT = 8; // αποτελεσματα ανα ομαδα

type CustomerRef = { customerNumber: string; name: string };
/** Πού βρίσκεται κάτι: Πελάτης › Workflow › Status › Ruleset (όσα υπάρχουν). */
type Path = { customer: CustomerRef | null; parts: string[] };

@Injectable()
export class SearchService {
  constructor(@InjectDb() private db: DB) {}

  async search(raw: string, customer?: string) {
    const q = fold(raw.trim());
    // τα % _ \ ειναι ειδικα στο like, εδω τα θελουμε σαν απλους χαρακτηρες (π.χ. RS_Create)
    const escaped = q.replace(/[\\%_]/g, '\\$&');
    const has = (col: AnyPgColumn) => sql`${folded(col)} like ${`%${escaped}%`}`;
    // τα queries τρεχουν παραλληλα με το Promise.all για να ειναι πιο γρηγορο
    const [customerRows, articleRows, rulesetRows, ruleRows] = await Promise.all([
      this.db.select({ id: customers.id, customerNumber: customers.customerNumber, name: customers.name }).from(customers)
        // ο αριθμός ταιριάζει από την αρχή, το όνομα οπουδήποτε
        .where(or(like(customers.customerNumber, `${escaped}%`), has(customers.name)))
        // μεχρι 6 πελατες, περισσοτεροι δεν χωρανε στο popup
        .orderBy(customers.customerNumber).limit(6),
      this.db.select({ id: wikiArticles.id, title: wikiArticles.title, category: wikiArticles.category }).from(wikiArticles)
        // ψαχνουμε σε τιτλο, κειμενο και στα πεδια myClaim / weDAT του αρθρου
        .where(or(has(wikiArticles.title), has(wikiArticles.body), has(wikiArticles.myclaimFields), has(wikiArticles.wedatFields)))
        // πρώτα όσα ταιριάζουν στον τίτλο
        .orderBy(desc(has(wikiArticles.title)), wikiArticles.title).limit(LIMIT),
      this.db.select({ id: rulesets.id, name: rulesets.name }).from(rulesets)
        // και απο το status στο οποιο τρεχει
        .where(and(isNull(rulesets.archivedAt), or(
          has(rulesets.name), has(rulesets.description), has(rulesets.trigger),
          exists(this.db.select({ one: sql`1` }).from(rulesetSteps).innerJoin(workflowSteps, eq(workflowSteps.id, rulesetSteps.stepId))
            .where(and(eq(rulesetSteps.rulesetId, rulesets.id), has(workflowSteps.name)))),
        )))
        .orderBy(desc(has(rulesets.name)), rulesets.name, rulesets.id).limit(LIMIT),
      // οχι μεσα στον κωδικα / requests: θα εβγαζε πολλα ασχετα
      this.db.select({ id: rules.id, name: rules.name }).from(rules)
        .where(and(isNull(rules.archivedAt), or(has(rules.name), has(rules.description), has(rules.myclaimId))))
        .orderBy(desc(has(rules.name)), rules.name, rules.id).limit(LIMIT),
    ]);

    const ruleIds = ruleRows.map((r) => r.id);
    const [links, owners] = ruleIds.length
      ? await Promise.all([
          this.db.select({ ruleId: rulesetRules.ruleId, id: rulesets.id, name: rulesets.name }).from(rulesetRules)
            .innerJoin(rulesets, eq(rulesets.id, rulesetRules.rulesetId)).where(and(inArray(rulesetRules.ruleId, ruleIds), isNull(rulesets.archivedAt))),
          this.db.select({ ruleId: ruleCustomers.ruleId, customerNumber: customers.customerNumber, name: customers.name }).from(ruleCustomers)
            .innerJoin(customers, eq(customers.id, ruleCustomers.customerId)).where(inArray(ruleCustomers.ruleId, ruleIds)),
        ])
      : [[], []];
    const paths = await this.rulesetPaths([...new Set([...rulesetRows.map((r) => r.id), ...links.map((l) => l.id)])]);

    /** Η πιο χρήσιμη διαδρομή και πόσες ακόμα υπάρχουν: του ανοιχτού πελάτη, που ταιριάζει στην αναζήτηση, η πιο πλήρης. */
    const best = (list: Path[]) => {
      const rank = (p: Path) => [
        customer && p.customer?.customerNumber === customer ? 0 : 1,
        p.parts.some((x) => fold(x).includes(q)) ? 0 : 1,
        p.customer ? 0 : 1,
        -p.parts.length,
      ];
      const label = (p: Path) => [p.customer?.name ?? '', ...p.parts].join(' › ');
      const sorted = list.map((p) => ({ p, r: rank(p), l: label(p) })).sort((a, b) => {
        const i = a.r.findIndex((v, k) => v !== b.r[k]);
        return i >= 0 ? a.r[i] - b.r[i] : a.l.localeCompare(b.l, 'el');
      });
      return { path: sorted[0]?.p ?? null, morePaths: Math.max(0, sorted.length - 1) };
    };

    return {
      customers: customerRows,
      articles: articleRows,
      rulesets: rulesetRows.map((r) => ({ ...r, ...best(paths.get(r.id) ?? []) })),
      rules: ruleRows.map((r) => {
        const via = links.filter((l) => l.ruleId === r.id).flatMap((l): Path[] => {
          const own = paths.get(l.id) ?? [];
          return (own.length ? own : [{ customer: null, parts: [] }]).map((p) => ({ ...p, parts: [...p.parts, l.name] }));
        });
        const direct = owners.filter((o) => o.ruleId === r.id).map(({ customerNumber, name }) => ({ customerNumber, name }));
        return { ...r, ...best(withDirect(via, direct)) };
      }),
    };
  }

  /** Όλες οι διαδρομές κάθε ruleset: μέσα από τα statuses όπου τρέχει και από τους πελάτες που το έχουν απευθείας. */
  private async rulesetPaths(ids: number[]) {
    const out = new Map<number, Path[]>();
    if (!ids.length) return out;
    const [steps, direct] = await Promise.all([
      this.db.select({
        rulesetId: rulesetSteps.rulesetId, workflow: workflows.name, step: workflowSteps.name,
        customerNumber: customers.customerNumber, customerName: customers.name,
      }).from(rulesetSteps)
        .innerJoin(workflowSteps, eq(workflowSteps.id, rulesetSteps.stepId))
        .innerJoin(workflows, eq(workflows.id, workflowSteps.workflowId))
        // ο πελατης του workflow: απο το workflow_customers, ή απο το αιτημα αν ειναι workflow αιτηματος
        .leftJoin(workflowCustomers, eq(workflowCustomers.workflowId, workflows.id))
        .leftJoin(customerRequests, eq(customerRequests.id, workflows.requestId))
        .leftJoin(customers, sql`${customers.id} = coalesce(${workflowCustomers.customerId}, ${customerRequests.customerId})`)
        .where(inArray(rulesetSteps.rulesetId, ids)),
      this.db.select({ rulesetId: rulesetCustomers.rulesetId, customerNumber: customers.customerNumber, name: customers.name })
        .from(rulesetCustomers).innerJoin(customers, eq(customers.id, rulesetCustomers.customerId))
        .where(inArray(rulesetCustomers.rulesetId, ids)),
    ]);
    for (const id of ids) {
      const via = steps.filter((s) => s.rulesetId === id).map((s): Path => ({
        customer: s.customerNumber && s.customerName ? { customerNumber: s.customerNumber, name: s.customerName } : null,
        parts: [s.workflow, s.step],
      }));
      out.set(id, withDirect(via, direct.filter((d) => d.rulesetId === id).map(({ customerNumber, name }) => ({ customerNumber, name }))));
    }
    return out;
  }
}

/** Προσθέτει σκέτο «Πελάτης» για όσους δεν έχουν ήδη πιο πλήρη διαδρομή. */
function withDirect(via: Path[], direct: CustomerRef[]): Path[] {
  const known = new Set(via.map((p) => p.customer?.customerNumber));
  return [...via, ...direct.filter((c) => !known.has(c.customerNumber)).map((customer) => ({ customer, parts: [] }))];
}

@ApiTags('search') @ApiCookieAuth() @ApiSecurity('api-key')
@Controller('search')
export class SearchController {
  constructor(private svc: SearchService) {}

  @Get() @ApiOperation({ summary: 'Spotlight: πελάτες, rulesets, rules και άρθρα wiki' })
  search(@Query() q: SearchQuery) {
    return this.svc.search(q.q, q.customer);
  }
}

@Module({ controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
