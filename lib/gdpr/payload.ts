/**
 * What of a `notification_log.payload` the Article 20 export may carry
 * (the project documentation §2.5). The payload is written by whichever
 * module notifies, and a future shape could name a colleague — a swap is
 * between two people — so the export copies only fields known to describe the
 * recipient's own shift, leave or schedule. An allowlist, not a denylist: a
 * field nobody reviewed is dropped, not leaked.
 *
 * A swap's `shiftId` is left out. On an offer the subject received it is the
 * colleague's assignment, which the `shiftSwaps` section withholds for the same
 * reason, and the payload cannot tell the two directions apart; the date, times,
 * location and role already say what the notification was about.
 */
const schedule = ['periodId', 'startDate', 'endDate', 'locationName'];
const swap = ['swapId', 'date', 'startTime', 'endTime', 'locationName', 'roleName'];
const leave = ['leaveRequestId', 'startDate', 'endDate', 'type'];
const reminder = ['shiftId', 'date', 'startTime', 'endTime', 'locationName', 'roleName'];
/** An ask to cover is about an open shift, never a colleague's; the request id is the subject's own. */
const cover = ['coverRequestId', 'shiftId', 'date', 'startTime', 'endTime', 'locationName', 'roleName'];

const allowed: Record<string, string[]> = {
  schedule_published: schedule,
  schedule_changed: schedule,
  schedule_cancelled: schedule,
  swap_requested: swap,
  swap_open_posted: swap,
  swap_accepted: swap,
  swap_approved: swap,
  swap_assigned: swap,
  swap_declined: swap,
  swap_withdrawn: swap,
  swap_closed: swap,
  shift_reminder: reminder,
  clock_in_reminder: reminder,
  clock_out_reminder: reminder,
  cover_requested: cover,
  cover_withdrawn: cover,
  cover_confirmed: cover,
  cover_closed: cover,
  leave_approved: leave,
  leave_declined: leave,
};

export function exportablePayload(eventType: string, payload: unknown): Record<string, unknown> {
  const fields = Object.hasOwn(allowed, eventType) ? allowed[eventType] : [];
  const source = (payload !== null && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]]));
}
