import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

/**
 * Αντικαθιστά τις συνδέσεις many-to-many (π.χ. rule ↔ customers).
 * ids === undefined → δεν αλλάζει τίποτα· [] → σβήνει όλες τις συνδέσεις.
 */
// παραδειγμα: setLinks(tx, ruleCustomers, ruleCustomers.ruleId, 5, 'customerId', 'ruleId', [1,2])
// σβηνει ολους τους πελατες του rule 5 και βαζει τους 1 και 2
// το tx ειναι any γιατι δεν βρηκα πως να το κανω σωστο τυπο με το drizzle, sorry
export async function setLinks(
  tx: any,
  table: PgTable,
  ownerCol: PgColumn,
  ownerId: number,
  otherKey: string,
  ownerKey: string,
  ids?: number[],
) {
  if (ids === undefined) return;
  await tx.delete(table).where(eq(ownerCol, ownerId));
  // το new Set βγαζει τα διπλα ids, αλιως σκαει το primary key της βασης
  if (ids.length) await tx.insert(table).values([...new Set(ids)].map((id) => ({ [ownerKey]: ownerId, [otherKey]: id })));
}
