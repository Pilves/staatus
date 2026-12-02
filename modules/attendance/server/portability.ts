import { and, asc, eq, inArray } from 'drizzle-orm';
import { location, timeEntry, timeEntryCorrection, tipAllocation, tipPool } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import type { EntryStatus } from './types';

/**
 * The attendance section of an Article 20 export (T&A design §2 "GDPR").
 *
 * Instants are ISO strings, like every other section of the document: this is
 * the serialised shape, not the report vocabulary in `types.ts`.
 *
 * `corrected_by_user_id` is deliberately absent from a correction. The subject
 * is entitled to know that their hours were changed, when, and why — that is
 * their data. *Which manager* changed them is the manager's, and a portability
 * document carries one subject only (the same reason `leave_request`'s decider
 * is left out of the scheduling sections). `created_by_user_id` on an entry is
 * omitted for the same reason: on a manager-created entry it names them.
 */
export type AttendanceExport = {
  timeEntries: {
    id: string;
    kind: 'scheduled' | 'unscheduled';
    status: EntryStatus;
    locationName: string;
    /** The shift this was clocked against, as snapshotted at clock-in. */
    shiftId: string | null;
    scheduledStartAt: string | null;
    scheduledEndAt: string | null;
    clockedInAt: string;
    /** Null while the entry is still open. */
    clockedOutAt: string | null;
    note: string | null;
    createdAt: string;
  }[];
  corrections: {
    id: string;
    timeEntryId: string;
    kind: 'create' | 'edit' | 'void' | 'auto_close';
    reason: string;
    beforeClockedInAt: string | null;
    beforeClockedOutAt: string | null;
    afterClockedInAt: string | null;
    afterClockedOutAt: string | null;
    beforeStatus: EntryStatus | null;
    afterStatus: EntryStatus | null;
    correctedAt: string;
  }[];
  /**
   * The subject's own share of each saved tip pool (§3b.7), oldest first. Who
   * saved the pool and the colleagues' shares are not theirs and are left out.
   */
  tipAllocations: {
    poolId: string;
    periodFrom: string;
    periodTo: string;
    locationName: string;
    group: 'kitchen' | 'staff';
    workedMinutes: number;
    amountCents: number;
  }[];
};

const iso = (value: Date | null) => value?.toISOString() ?? null;

/**
 * Every time entry the subject worked and every correction made to one, oldest
 * first. Voided entries are included: a voided row is still a record of what
 * was claimed about them and why it was struck.
 *
 * The caller owns the transaction, so the tenant context is already set and the
 * platform export route can assemble one document from several modules without
 * either module knowing about the other.
 */
export async function exportMyAttendance(
  tx: Tx,
  businessId: string,
  employeeId: string,
): Promise<AttendanceExport> {
  const entries = await tx
    .select({
      id: timeEntry.id,
      kind: timeEntry.kind,
      status: timeEntry.status,
      locationName: location.name,
      shiftId: timeEntry.shiftId,
      scheduledStartAt: timeEntry.scheduledStartAt,
      scheduledEndAt: timeEntry.scheduledEndAt,
      clockedInAt: timeEntry.clockedInAt,
      clockedOutAt: timeEntry.clockedOutAt,
      note: timeEntry.note,
      createdAt: timeEntry.createdAt,
    })
    .from(timeEntry)
    .innerJoin(location, and(
      eq(location.id, timeEntry.locationId),
      eq(location.businessId, timeEntry.businessId),
    ))
    .where(and(eq(timeEntry.businessId, businessId), eq(timeEntry.employeeId, employeeId)))
    .orderBy(asc(timeEntry.clockedInAt), asc(timeEntry.id));

  // Selected by subquery rather than from the ids above, so an entry created
  // between the two statements cannot leave its corrections out of the document.
  const corrections = await tx
    .select({
      id: timeEntryCorrection.id,
      timeEntryId: timeEntryCorrection.timeEntryId,
      kind: timeEntryCorrection.kind,
      reason: timeEntryCorrection.reason,
      beforeClockedInAt: timeEntryCorrection.beforeClockedInAt,
      beforeClockedOutAt: timeEntryCorrection.beforeClockedOutAt,
      afterClockedInAt: timeEntryCorrection.afterClockedInAt,
      afterClockedOutAt: timeEntryCorrection.afterClockedOutAt,
      beforeStatus: timeEntryCorrection.beforeStatus,
      afterStatus: timeEntryCorrection.afterStatus,
      correctedAt: timeEntryCorrection.correctedAt,
    })
    .from(timeEntryCorrection)
    .where(and(
      eq(timeEntryCorrection.businessId, businessId),
      inArray(
        timeEntryCorrection.timeEntryId,
        tx.select({ id: timeEntry.id }).from(timeEntry).where(and(
          eq(timeEntry.businessId, businessId),
          eq(timeEntry.employeeId, employeeId),
        )),
      ),
    ))
    .orderBy(asc(timeEntryCorrection.correctedAt), asc(timeEntryCorrection.id));

  const tips = await tx
    .select({
      poolId: tipPool.id,
      periodFrom: tipPool.periodFrom,
      periodTo: tipPool.periodTo,
      locationName: location.name,
      group: tipAllocation.tipGroup,
      workedMinutes: tipAllocation.workedMinutes,
      amountCents: tipAllocation.amountCents,
    })
    .from(tipAllocation)
    .innerJoin(tipPool, and(eq(tipPool.id, tipAllocation.poolId), eq(tipPool.businessId, tipAllocation.businessId)))
    .innerJoin(location, and(eq(location.id, tipPool.locationId), eq(location.businessId, tipPool.businessId)))
    .where(and(eq(tipAllocation.businessId, businessId), eq(tipAllocation.employeeId, employeeId)))
    .orderBy(asc(tipPool.periodFrom), asc(tipPool.createdAt), asc(tipPool.id));

  return {
    timeEntries: entries.map((row) => ({
      ...row,
      scheduledStartAt: iso(row.scheduledStartAt),
      scheduledEndAt: iso(row.scheduledEndAt),
      clockedInAt: row.clockedInAt.toISOString(),
      clockedOutAt: iso(row.clockedOutAt),
      createdAt: row.createdAt.toISOString(),
    })),
    corrections: corrections.map((row) => ({
      ...row,
      beforeClockedInAt: iso(row.beforeClockedInAt),
      beforeClockedOutAt: iso(row.beforeClockedOutAt),
      afterClockedInAt: iso(row.afterClockedInAt),
      afterClockedOutAt: iso(row.afterClockedOutAt),
      correctedAt: row.correctedAt.toISOString(),
    })),
    tipAllocations: tips,
  };
}

/**
 * Every location the given people clocked in at or shared a tip pool at,
 * attendance's half of where their records lie, for deciding whether a
 * location manager may carry out their export or erasure.
 */
export async function attendanceLocations(tx: Tx, businessId: string, employeeIds: string[]): Promise<{ employeeId: string; locationId: string }[]> {
  if (employeeIds.length === 0) return [];
  const clocked = await tx.selectDistinct({ employeeId: timeEntry.employeeId, locationId: timeEntry.locationId }).from(timeEntry)
    .where(and(eq(timeEntry.businessId, businessId), inArray(timeEntry.employeeId, employeeIds)));
  const tipped = await tx.selectDistinct({ employeeId: tipAllocation.employeeId, locationId: tipPool.locationId }).from(tipAllocation)
    .innerJoin(tipPool, and(eq(tipPool.id, tipAllocation.poolId), eq(tipPool.businessId, tipAllocation.businessId)))
    .where(and(eq(tipAllocation.businessId, businessId), inArray(tipAllocation.employeeId, employeeIds)));
  return [...clocked, ...tipped];
}
