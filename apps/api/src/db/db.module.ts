import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { createDb } from './client';

// tokens για το dependency injection του nest. με @InjectDb() παιρνεις την βαση σε ενα service
export const DB = 'DB';
export const PG_POOL = 'PG_POOL';
export const InjectDb = () => Inject(DB);

// φτιαχνετε μια φορα οταν φορτωνει το αρχειο, ολη η εφαρμογη μοιραζεται το ιδιο pool
const { db, pool } = createDb();

@Global()
@Module({
  providers: [
    { provide: DB, useValue: db },
    { provide: PG_POOL, useValue: pool },
  ],
  exports: [DB, PG_POOL],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private pool: Pool) {}
  // οταν κλεινει η εφαρμογη κλεινουμε και τις συνδεσεις, αλιως τα tests δεν τελειωνουν ποτε (jest κολαει)
  async onApplicationShutdown() {
    await this.pool.end();
  }
}
