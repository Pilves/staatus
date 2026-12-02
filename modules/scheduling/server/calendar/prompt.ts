import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { calendarOAuthConfig } from '@/lib/calendar/oauth';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '../access';

/** `disconnected` reads as `not_connected`: either way Connect is the next step. */
export type CalendarStatus = 'connected' | 'not_connected' | 'reconnect_required';
export type CalendarPrompt = { status: CalendarStatus; dismissed: boolean };

/**
 * The owner's Google Calendar connection as the setup checklist and the
 * Overview card ask about it (§3.5). `prompt: null` means the
 * platform has no calendar OAuth configured, so there is nothing to offer.
 */
export async function readCalendarPrompt(request: OwnerRequest): Promise<{ prompt: CalendarPrompt | null } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!calendarOAuthConfig()) return { prompt: null };
  // A Not now said before the business connected does not outlive a later
  // disconnect: the card returns until the owner answers it again.
  const row = await withTenantContext(access.businessId, async (tx) => (await tx.execute(sql`
    select c.status, b.calendar_prompt_dismissed_at > coalesce(c.updated_at, '-infinity') as dismissed
    from public.business b
    left join scheduling.google_calendar_connection c on c.business_id = b.id
    where b.id = ${access.businessId}`)).rows[0]);
  const status = row?.status === 'connected' || row?.status === 'reconnect_required' ? row.status : 'not_connected';
  return { prompt: { status, dismissed: row?.dismissed === true } };
}

/**
 * "Not now" hides only the invitation to connect. A connection that broke
 * stops every calendar update, so Reconnect shows regardless.
 */
export function showCalendarCard(prompt: CalendarPrompt | null): prompt is CalendarPrompt {
  return prompt !== null && (prompt.status === 'reconnect_required' || (prompt.status === 'not_connected' && !prompt.dismissed));
}

export async function dismissCalendarPrompt(request: OwnerRequest): Promise<{ ok: true } | { error: OwnerAccessError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  // `business` has no RLS (tenant root, §2.1); the id comes from `ownerAccess`,
  // so this can only touch the caller's own business.
  await withTenantContext(access.businessId, (tx) => tx.execute(sql`
    update public.business set calendar_prompt_dismissed_at = now()
    where id = ${access.businessId}`));
  return { ok: true };
}
