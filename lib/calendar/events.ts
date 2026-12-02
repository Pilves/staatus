import { z } from 'zod';

/**
 * The three Calendar v3 calls the sync needs: insert, patch, delete
 * (the project documentation §3.5). Patch rather than update, so a
 * field this app does not model — a reminder a manager set by hand, or a colour
 * on a person without one in Staatus (`colorId` below) — survives a resync.
 *
 * The access token travels in the Authorization header, never the URL, but the
 * fixed error code is kept anyway: a persisted job failure is read by people.
 * `sendUpdates=none`: a sync never emails anyone, even if guests come back.
 */
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const REQUEST_TIMEOUT_MS = 10_000;

const createdEvent = z.object({ id: z.string().min(1) });

/** What one shift looks like on the team calendar. */
export type CalendarEvent = {
  summary: string;
  start: { dateTime: string };
  end: { dateTime: string };
  /** Sent empty (§3.5): team events have no guests, and it clears any an older sync added. */
  attendees: { email: string }[];
  /** A link to the team schedule in Staatus, when the root domain is known. */
  description?: string;
  /**
   * A Google event colour id (`'1'`–`'11'`), or null to clear one.
   * Left out, the patch keeps whatever colour the event has.
   */
  colorId?: string | null;
};

function eventsUrl(calendarId: string, eventId?: string): string {
  const base = `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`;
  return `${eventId === undefined ? base : `${base}/${encodeURIComponent(eventId)}`}?sendUpdates=none`;
}

async function call(token: string, url: string, method: string, event?: CalendarEvent): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(event === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(event === undefined ? {} : { body: JSON.stringify(event) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('calendar_request_failed');
  }
}

export async function insertEvent(token: string, calendarId: string, event: CalendarEvent): Promise<string> {
  const response = await call(token, eventsUrl(calendarId), 'POST', event);
  if (!response.ok) throw new Error('calendar_request_failed');
  const parsed = createdEvent.safeParse(await response.json().catch(() => null));
  // Without the id there is nothing to store, and a retry would insert a
  // second event for the same shift.
  if (!parsed.success) throw new Error('calendar_request_failed');
  return parsed.data.id;
}

export async function patchEvent(
  token: string,
  calendarId: string,
  eventId: string,
  event: CalendarEvent,
): Promise<void> {
  const response = await call(token, eventsUrl(calendarId, eventId), 'PATCH', event);
  if (!response.ok) throw new Error('calendar_request_failed');
}

/** 404 and 410 are the state the delete wanted: the event is already gone. */
export async function deleteEvent(token: string, calendarId: string, eventId: string): Promise<void> {
  const response = await call(token, eventsUrl(calendarId, eventId), 'DELETE');
  if (!response.ok && response.status !== 404 && response.status !== 410) {
    throw new Error('calendar_request_failed');
  }
}
