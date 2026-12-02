/**
 * Reader access on a location's team calendar for an employee who chose
 * "whole team" (the project documentation §3.5). Same shape as
 * `events.ts`: `fetch`, the token in the header, and a fixed error code that
 * never carries the address or the response, because a failed job's error is
 * persisted and read by people.
 *
 * The rule id is `user:<email>`, so a grant is idempotent by construction and a
 * revoke needs no lookup. The service account must be able to manage sharing
 * on the calendar, which is more than the editor access sync needs.
 */
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const REQUEST_TIMEOUT_MS = 10_000;

const aclUrl = (calendarId: string, ruleId?: string): string => {
  const base = `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/acl`;
  return ruleId === undefined ? base : `${base}/${encodeURIComponent(ruleId)}`;
};

async function call(token: string, url: string, method: string, body?: unknown): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('calendar_request_failed');
  }
}

/**
 * 409 is a rule that already exists: the grant wanted is in place. Google's
 * "shared with you" email is suppressed because grants are retried and redone on
 * every address change; Me's Add link is the one way in (§3.5).
 */
export async function insertAclReader(token: string, calendarId: string, email: string): Promise<void> {
  const response = await call(token, `${aclUrl(calendarId)}?sendNotifications=false`, 'POST', { role: 'reader', scope: { type: 'user', value: email } });
  if (!response.ok && response.status !== 409) throw new Error(`calendar_request_failed_${response.status}`);
}

/** 404 and 410 are the state the revoke wanted: there is no rule. */
export async function deleteAclReader(token: string, calendarId: string, email: string): Promise<void> {
  const response = await call(token, aclUrl(calendarId, `user:${email}`), 'DELETE');
  if (!response.ok && response.status !== 404 && response.status !== 410) {
    throw new Error(`calendar_request_failed_${response.status}`);
  }
}
