import { Injectable } from '@nestjs/common';
import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import { DB, InjectDb } from '../db/db.module';
import type { DB as Database } from '../db/client';
import { changeLog } from '../db/schema';

/** Logins, χρήστες και API keys: τα βλέπει μόνο ο admin. */
export const ADMIN_ONLY_TYPES = ['User', 'ApiKey'];

// Γράφει αυτόματα μια εγγραφή ιστορικού σε κάθε create/update.
// Δέχεται και transaction (tx) ώστε αλλαγή + ιστορικό να γράφονται μαζί ή καθόλου.
@Injectable()
export class ChangeLogService {
  constructor(@InjectDb() private db: Database) {}

  // γραφει μια γραμμη στον πινακα change_log
  // το tx ειναι προαιρετικο, αν δεν το δωσεις χρησιμοποιει την κανονικη συνδεση
  async log(
    entry: { entityType: string; entityId: number; action: string; reason?: string; author: string },
    tx: Pick<Database, 'insert'> = this.db,
  ) {
    await tx.insert(changeLog).values(entry);
  }

  // φερνει το ιστορικο με σελιδοποιηση, τα πιο καινουργια πρωτα
  async list(q: { entityType?: string; entityId?: number; page: number; pageSize: number }, isAdmin: boolean) {
    // το and() αγνοει τα undefined, οποτε αν δεν δωσεις φιλτρο απλα δεν μπαινει
    const where = and(
      q.entityType ? eq(changeLog.entityType, q.entityType) : undefined,
      q.entityId ? eq(changeLog.entityId, q.entityId) : undefined,
      isAdmin ? undefined : notInArray(changeLog.entityType, ADMIN_ONLY_TYPES),
    );
    const items = await this.db.select().from(changeLog).where(where)
      .orderBy(desc(changeLog.createdAt), desc(changeLog.id))
      .limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    // δευτερο query για να ξερουμε ποσα ειναι συνολικα (για το pagination στο frontend)
    // το ::int ειναι γιατι το postgres γυρναει το count σαν string
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(changeLog).where(where);
    return { items, total: count, page: q.page, pageSize: q.pageSize };
  }
}
