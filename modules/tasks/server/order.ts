import { and, asc, eq, sql } from 'drizzle-orm';
import { task } from '@/db/schema';
import type { Tx } from '@/db/tx';

// Dense positions (§3d.2, §3d.3 "Order"). Callers hold the project row lock, so
// they read a section's order, change it in memory and write it back whole;
// nothing else in the project moves meanwhile.

/** A section's tasks in order, completed ones included: they keep their place. */
export async function sectionTaskIds(tx: Tx, businessId: string, sectionId: string): Promise<string[]> {
  const rows = await tx.select({ id: task.id }).from(task)
    .where(and(eq(task.businessId, businessId), eq(task.sectionId, sectionId)))
    .orderBy(asc(task.position), asc(task.createdAt), asc(task.id));
  return rows.map((row) => row.id);
}

/**
 * Makes `ids` the section's tasks at positions 0…n-1, moving any that sit in
 * another section of the project. Only rows whose place changes are written,
 * and a task that changes section counts as updated.
 */
export async function writeTaskOrder(tx: Tx, businessId: string, sectionId: string, ids: string[]) {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update tasks.task t
    set position = o.ord - 1,
      section_id = ${sectionId},
      updated_at = case when t.section_id <> ${sectionId} then now() else t.updated_at end
    from unnest(${sql.param(ids)}::uuid[]) with ordinality as o(id, ord)
    where t.id = o.id and t.business_id = ${businessId}
      and (t.position <> o.ord - 1 or t.section_id <> ${sectionId})`);
}

/** An index beyond the end lands at the end, a negative one at the start, never an error. */
export function placeAt(ids: string[], id: string, index: number): string[] {
  const rest = ids.filter((other) => other !== id);
  rest.splice(Math.min(Math.max(index, 0), rest.length), 0, id);
  return rest;
}

export async function writeSectionOrder(tx: Tx, businessId: string, ids: string[]) {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update tasks.section s set position = o.ord - 1
    from unnest(${sql.param(ids)}::uuid[]) with ordinality as o(id, ord)
    where s.id = o.id and s.business_id = ${businessId} and s.position <> o.ord - 1`);
}

/** The server's order of the sections a write touched, for the client to adopt (§3d.3). */
export type SectionOrder = { sectionId: string; taskIds: string[] };

export async function sectionOrders(tx: Tx, businessId: string, sectionIds: string[]): Promise<SectionOrder[]> {
  const orders: SectionOrder[] = [];
  for (const sectionId of [...new Set(sectionIds)]) {
    orders.push({ sectionId, taskIds: await sectionTaskIds(tx, businessId, sectionId) });
  }
  return orders;
}
