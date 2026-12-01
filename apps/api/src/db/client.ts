import 'dotenv/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

// ο τυπος της βασης μας, τον χρησιμοποιουμε παντου στα services
export type DB = NodePgDatabase<typeof schema>;

// φτιαχνει το pool με τις συνδεσεις στο postgres και το drizzle απο πανω
// γυρναμε και το pool για να το κλεισουμε στο τελος
export function createDb(url = process.env.DATABASE_URL): { db: DB; pool: Pool } {
  // idleTimeoutMillis: 0 = οι αδρανείς συνδέσεις ΔΕΝ κλείνουν. Με την προεπιλογή (10s) μετά από λίγη
  // αδράνεια κάθε αίτημα άνοιγε νέα σύνδεση, που στα Windows (ξεχωριστή διεργασία postgres + antivirus)
  // κοστίζει 0,5–2s η καθεμία → η αποθήκευση έκανε έως ~20s.
  const pool = new Pool({ connectionString: url, idleTimeoutMillis: 0 });
  return { db: drizzle(pool, { schema }), pool };
}
