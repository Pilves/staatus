import { authJson, isSameOrigin } from '../auth/http';
import type { EmployeeDataExport } from '../gdpr/portability';

const statuses: Record<string, number> = {
  invalid_request: 400,
  invalid_id: 400,
  unknown_location: 400,
  unknown_role: 400,
  unknown_employee: 400,
  accounting_window_too_short: 400,
  unknown_jurisdiction: 409,
  no_email: 400,
  unauthorized: 401,
  forbidden: 403,
  module_disabled: 403,
  subscription_required: 403,
  not_found: 404,
  already_linked: 409,
  name_taken: 409,
  not_draft: 409,
  not_published: 409,
  holidays_unknown: 409,
  unsupported_jurisdiction: 409,
  jurisdiction_unsupported: 409,
  period_exists: 409,
  period_overlap: 409,
  period_not_draft: 409,
  not_deletable: 409,
  referenced: 409,
  erased: 409,
  shift_overlap: 409,
  claim_restricted: 409,
  claim_check_unavailable: 503,
  colleague_unavailable: 409,
  swap_restricted: 409,
  shift_already_filled: 409,
  candidate_unavailable: 409,
  shift_in_past: 409,
  shift_not_mine: 409,
  shift_unavailable: 409,
  shift_started: 409,
  swap_exists: 409,
  not_eligible: 409,
  not_pending: 409,
  not_accepted: 409,
  import_stale: 409,
  period_not_ended: 409,
  entries_open: 409,
  period_closed: 409,
  last_owner: 409,
  owner_access: 409,
  changed: 409,
  already_asked: 409,
  cover_expired: 409,
  cover_closed: 409,
  draft_required: 409,
};

/** The HTTP status one operation error code maps to; the operations API (`lib/operations`) answers with the same table. */
export function errorStatus(error: string): number {
  return statuses[error] ?? 400;
}

export function apiError(error: string, extra?: Record<string, unknown>) {
  return authJson({ error, ...extra }, errorStatus(error));
}

/**
 * A browser sends no `Origin` header on the download navigation the portability
 * export exists for, so `isSameOrigin` would refuse the very request the
 * `Content-Disposition` is written for. Only a present, foreign origin is
 * rejected: a cross-site read of the JSON is stopped by CORS and `nosniff`, and
 * a forced navigation only writes the file to the victim's own disk. Every
 * state-changing route keeps the strict check.
 */
export function foreignOrigin(request: Request): boolean {
  return request.headers.get('origin') !== null && !isSameOrigin(request);
}

/** Article 20 download: JSON the browser saves rather than renders (§2.5). */
export function exportDownload(data: EmployeeDataExport) {
  const response = authJson(data);
  response.headers.set('Content-Disposition', `attachment; filename="staatus-export-${data.employee.id}.json"`);
  return response;
}
