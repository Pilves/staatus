import { authJson } from '../../../lib/auth/http';
import { apiError } from '../../../lib/http/owner';

/**
 * The codes attendance adds. Everything else — access, validation, the shared
 * `not_found` and `unknown_employee` — uses the shared mapper, so the two
 * modules cannot drift on what a 401 or a 403 means.
 *
 * A refusal here is a conflict with the current state, not a bad request: the
 * employee is already clocked in, is not clocked in, or the shift is not one
 * that can be started now, or the entry is voided, still open or in a
 * closed payroll period. `unknown_location` and `invalid_range` are the
 * caller's input and stay 400.
 */
const statuses: Record<string, number> = {
  attendance_disabled: 409,
  clock_in_disabled: 409,
  already_clocked_in: 409,
  not_clocked_in: 409,
  shift_not_mine: 409,
  shift_not_now: 409,
  entry_voided: 409,
  entry_open: 409,
  period_closed: 409,
  edit_window_closed: 409,
  entry_overlap: 409,
  shift_has_entry: 409,
  future_time: 400,
  duration_exceeded: 400,
  unknown_location: 400,
  invalid_range: 400,
  // Kiosk (§3b.4): a disconnected device and a wrong PIN are refusals of the
  // caller, a lockout is asked to come back later, a malformed PIN is input.
  revoked: 403,
  wrong_pin: 403,
  pin_locked: 429,
  invalid_pin: 400,
  // Tip pool (§3b.7): a range or amount is the caller's input; somebody still
  // clocked in, a group with nobody's hours and a preview the data has moved
  // on from are conflicts with the current state.
  range_reversed: 400,
  range_future: 400,
  range_too_long: 400,
  invalid_total: 400,
  invalid_percent: 400,
  open_entries: 409,
  group_without_hours: 409,
  preview_stale: 409,
  idempotency_conflict: 409,
};

/** `extra` carries what the screen names in the refusal: the people still clocked in, the group without hours. */
export function attendanceError(error: string, extra?: Record<string, unknown>) {
  const status = statuses[error];
  return status === undefined ? apiError(error, extra) : authJson({ error, ...extra }, status);
}
