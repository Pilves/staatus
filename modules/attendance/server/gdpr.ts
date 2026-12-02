import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { timeEntry, timeEntryCorrection } from '../../../db/schema/index';
import { ERASED } from '../../../lib/gdpr/requests';
import type { Tx } from '../../../db/tx';

/**
 * Attendance's half of an erasure (T&A design §2 "GDPR", accepted decision 3).
 *
 * The rows stay. A time entry is a working-time record the employer is obliged
 * to keep, and the `public.employee` row it points at is already `[deleted]`,
 * so the entries are pseudonymous once the person is: deleting them would
 * destroy a legal record without making anyone less identifiable. Only the free
 * text goes — an employee's clock-in `note` and a manager's correction `reason`
 * are written by a person about a person and routinely name one, and no rule
 * can tell which text does.
 *
 * Overwritten with the same sentinel as everywhere else rather than nulled: a
 * null reads as "nobody wrote one", and the row was retained, not deleted.
 * `reason` is NOT NULL, so it is always rewritten; `note` only where one exists.
 *
 * Called through `lib/gdpr/anonymise.ts`, never by scheduling — the two modules
 * do not talk to each other.
 */
export async function anonymiseAttendance(tx: Tx, businessId: string, employeeId: string) {
  await tx.update(timeEntry)
    .set({ note: ERASED })
    .where(and(
      eq(timeEntry.businessId, businessId),
      eq(timeEntry.employeeId, employeeId),
      isNotNull(timeEntry.note),
    ));

  // The audit rows carry no employee id of their own; the subject's entries are
  // what makes a correction theirs.
  await tx.update(timeEntryCorrection)
    .set({ reason: ERASED })
    .where(and(
      eq(timeEntryCorrection.businessId, businessId),
      inArray(
        timeEntryCorrection.timeEntryId,
        tx.select({ id: timeEntry.id }).from(timeEntry).where(and(
          eq(timeEntry.businessId, businessId),
          eq(timeEntry.employeeId, employeeId),
        )),
      ),
    ));
}
