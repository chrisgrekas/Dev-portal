import 'dotenv/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

// ο τυπος της βασης μας, τον χρησιμοποιουμε παντου στα services
export type DB = NodePgDatabase<typeof schema>;

// φτιαχνει το pool με τις συνδεσεις στο postgres και το drizzle απο πανω
// γυρναμε και το pool για να το κλεισουμε στο τελος
export function createDb(url = process.env.DATABASE_URL): { db: DB; pool: Pool } {
  const pool = new Pool({ connectionString: url });
  return { db: drizzle(pool, { schema }), pool };
}
