import { and, sql } from 'drizzle-orm';
import { z } from 'zod';
import { locationScopeSql, type OwnerRequest } from '@/lib/auth/tenant-access';
import { dueOn, parse, staff, tenantClock, type Refused } from './core';
import { loadMyTasks } from './views';

/**
 * The read the manager Overview's day panel calls (§3d.7 "Manager Overview"):
 * one day's tasks at the venues the caller sees, per venue and
 * section, with progress. Scheduling reaches Tasks only through this file
 * (`tests/guards/module-boundaries.test.ts`) and never reads `tasks.*` itself.
 *
 * Venues only: a business-wide project has no venue, and an archived one is
 * hidden from every list (§3d.3).
 */

export type OverviewTask = {
  id: string;
  title: string;
  dueTime: string | null;
  assigneeName: string | null;
  overdue: boolean;
};

export type OverviewSection = {
  projectId: string;
  projectName: string;
  sectionId: string;
  sectionName: string;
  total: number;
  done: number;
  overdue: number;
  /** The open tasks in board order; completed ones count in `done` only. */
  open: OverviewTask[];
};

export type OverviewVenue = { locationId: string; locationName: string; sections: OverviewSection[] };

/** `enabled: false` hides the section: the business has no Tasks access (§3d.3 "Module access"). */
export type OverviewTasks = { enabled: false } | { enabled: true; venues: OverviewVenue[] };

const query = z.object({ date: dueOn }).strict();

export async function getOverviewTasks(request: OwnerRequest, input: { date: string }): Promise<OverviewTasks | Refused> {
  const result = await staff(request, async (tx, access) => {
    const { date } = parse(query, input);
    const clock = await tenantClock(tx, access.businessId);
    const rows = await loadMyTasks(tx, access.businessId, clock, and(
      sql`t.due_on = ${date}::date`,
      sql`p.location_id is not null and p.archived_at is null`,
      locationScopeSql(access, sql`p.location_id`),
    )!, sql`l.name, p.location_id, p.name, p.id, s.position, s.id, t.position, t.id`);

    const venues: OverviewVenue[] = [];
    for (const row of rows) {
      let venue = venues.at(-1);
      if (venue?.locationId !== row.locationId) {
        venue = { locationId: row.locationId!, locationName: row.locationName!, sections: [] };
        venues.push(venue);
      }
      let section = venue.sections.at(-1);
      if (section?.sectionId !== row.sectionId) {
        section = {
          projectId: row.projectId, projectName: row.projectName, sectionId: row.sectionId, sectionName: row.sectionName,
          total: 0, done: 0, overdue: 0, open: [],
        };
        venue.sections.push(section);
      }
      section.total++;
      if (row.completedAt !== null) section.done++;
      else section.open.push({ id: row.id, title: row.title, dueTime: row.dueTime, assigneeName: row.assigneeName, overdue: row.overdue });
      if (row.overdue) section.overdue++;
    }
    return { enabled: true as const, venues };
  });
  return 'error' in result && result.error === 'module_disabled' ? { enabled: false } : result;
}
