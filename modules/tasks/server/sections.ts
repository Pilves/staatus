import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { taskRecurrence, taskSection } from '@/db/schema';
import type { OwnerRequest } from '@/lib/auth/tenant-access';
import {
  index, lockStaffSection, parse, pathId, projectSections, Refusal, staff, staffProject, text, uuid,
} from './core';
import { recordChanges } from './events';
import { placeAt, sectionOrders, sectionTaskIds, writeSectionOrder, writeTaskOrder } from './order';

// Sections (§3d.2, §3d.3 "Sections"): 1–20 per project, dense positions,
// renaming and reordering free. Every write returns the project's sections in
// their new order.

const MAX_SECTIONS = 20;

const createInput = z.object({ name: text(80), index: index.optional() }).strict();

export async function createSection(request: OwnerRequest, projectId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(createInput, input);
    const project = await staffProject(tx, access, pathId(projectId), true);
    const existing = await projectSections(tx, access.businessId, project.id);
    if (existing.length >= MAX_SECTIONS) throw new Refusal('invalid_input');
    const [created] = await tx.insert(taskSection)
      .values({ businessId: access.businessId, projectId: project.id, name: data.name, position: existing.length })
      .returning({ id: taskSection.id });
    if (data.index !== undefined) {
      await writeSectionOrder(tx, access.businessId, placeAt([...existing.map((s) => s.id), created.id], created.id, data.index));
    }
    return { sectionId: created.id, sections: await projectSections(tx, access.businessId, project.id) };
  });
}

const renameInput = z.object({ name: text(80) }).strict();

export async function updateSection(request: OwnerRequest, sectionId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const { name } = parse(renameInput, input);
    const id = pathId(sectionId);
    const { project } = await lockStaffSection(tx, access, id);
    await tx.update(taskSection).set({ name })
      .where(and(eq(taskSection.id, id), eq(taskSection.businessId, access.businessId)));
    return { sections: await projectSections(tx, access.businessId, project.id) };
  });
}

const moveInput = z.object({ index }).strict();

export async function moveSection(request: OwnerRequest, sectionId: string, input: unknown) {
  return staff(request, async (tx, access) => {
    const data = parse(moveInput, input);
    const id = pathId(sectionId);
    const { project, sections } = await lockStaffSection(tx, access, id);
    await writeSectionOrder(tx, access.businessId, placeAt(sections.map((s) => s.id), id, data.index));
    return { sections: await projectSections(tx, access.businessId, project.id) };
  });
}

const deleteInput = z.object({ moveTasksTo: uuid.optional() }).strict();

/**
 * §3d.4 `deleteSection`. Never the last one (`last_section`). A section holding
 * tasks or feeding a recurrence names the section they move to: its tasks are
 * appended there in their current order, each with a section change event, and
 * the recurrences are repointed, because neither key cascades.
 */
export async function deleteSection(request: OwnerRequest, sectionId: string, input: unknown = {}) {
  return staff(request, async (tx, access) => {
    const { moveTasksTo } = parse(deleteInput, input);
    const id = pathId(sectionId);
    const { project, sections } = await lockStaffSection(tx, access, id);
    if (sections.length === 1) throw new Refusal('last_section');

    const moving = await sectionTaskIds(tx, access.businessId, id);
    const { rows } = await tx.execute(sql`
      select exists (select 1 from tasks.recurrence where business_id = ${access.businessId} and section_id = ${id}) as feeds`);
    const feeds = (rows[0] as { feeds: boolean }).feeds;
    let order: Awaited<ReturnType<typeof sectionOrders>> = [];
    if (moving.length > 0 || feeds) {
      if (!moveTasksTo || moveTasksTo === id || !sections.some((s) => s.id === moveTasksTo)) {
        throw new Refusal('invalid_input');
      }
      const target = await sectionTaskIds(tx, access.businessId, moveTasksTo);
      await writeTaskOrder(tx, access.businessId, moveTasksTo, [...target, ...moving]);
      await recordChanges(tx, access.businessId, access.userId,
        moving.map((taskId) => ({ taskId, field: 'section' as const, before: id, after: moveTasksTo })));
      await tx.update(taskRecurrence).set({ sectionId: moveTasksTo, updatedAt: sql`now()` })
        .where(and(eq(taskRecurrence.businessId, access.businessId), eq(taskRecurrence.sectionId, id)));
      order = await sectionOrders(tx, access.businessId, [moveTasksTo]);
    }
    await tx.delete(taskSection).where(and(eq(taskSection.id, id), eq(taskSection.businessId, access.businessId)));
    await writeSectionOrder(tx, access.businessId, sections.filter((s) => s.id !== id).map((s) => s.id));
    return { sections: await projectSections(tx, access.businessId, project.id), order };
  });
}
