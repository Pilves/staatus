import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { getAccessToken, ACL_SCOPE } from '@/lib/calendar/auth';
import { calendarOAuthConfig, calendarTokenRequest, CalendarReconnectRequired, openToken, sealToken } from '@/lib/calendar/oauth';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { enqueueCalendarSync } from '../../jobs/scheduling-publish';
import { enqueueCalendarAccess } from '@/lib/jobs/calendar-access';
import { periodSyncStates } from './sync-state';

export const PROVISION_QUEUE = 'scheduling-calendar-provision';

export async function connectCalendar(identity: { businessId: string; userId: string }, google: { sub: string; email: string }, refreshToken?: string) {
  return withTenantContext(identity.businessId, async (tx) => {
    // Lock the tenant root so concurrent first connections cannot replace each other's Google identity.
    await tx.execute(sql`select id from public.business where id = ${identity.businessId} for update`);
    const { rows } = await tx.execute(sql`select google_sub, refresh_token_encrypted from scheduling.google_calendar_connection where business_id = ${identity.businessId} for update`);
    if (rows[0] && rows[0].google_sub !== google.sub) throw new Error('calendar_different_account');
    const encrypted = refreshToken ? sealToken(identity.businessId, refreshToken) : rows[0]?.refresh_token_encrypted;
    if (!encrypted) throw new Error('calendar_refresh_missing');
    await tx.execute(sql`
      insert into scheduling.google_calendar_connection (business_id,google_sub,google_email,refresh_token_encrypted,connected_by_user_id)
      values (${identity.businessId},${google.sub},${google.email},${encrypted},${identity.userId})
      on conflict (business_id) do update set google_email=excluded.google_email, refresh_token_encrypted=excluded.refresh_token_encrypted,
        connected_by_user_id=excluded.connected_by_user_id, status='connected', updated_at=now()`);
    await tx.execute(sql`
      insert into scheduling.google_calendar_location (business_id,location_id)
      select business_id,id from public.location where business_id=${identity.businessId} and gcal_calendar_id is null
      on conflict do nothing`);
    const locations = await tx.execute(sql`select location_id from scheduling.google_calendar_location where business_id=${identity.businessId} and (status in ('queued','failed') or (status='creating' and calendar_id is not null))`);
    for (const row of locations.rows) await enqueueJob(tx, PROVISION_QUEUE, { businessId: identity.businessId, locationId: String(row.location_id) });
    const periods = await tx.execute(sql`select id from scheduling.schedule_period where business_id=${identity.businessId} and status='published'`);
    for (const row of periods.rows) await enqueueCalendarSync(tx, { businessId: identity.businessId, periodId: String(row.id) });
    const employees = await tx.execute(sql`select id from public.employee where business_id=${identity.businessId} and calendar_mode in ('team','own') and erased_at is null`);
    for (const row of employees.rows) await enqueueCalendarAccess(tx, identity.businessId, String(row.id), true);
  });
}

export async function disconnectCalendar(businessId: string) {
  await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_connection
    set refresh_token_encrypted=null,status='disconnected',updated_at=now() where business_id=${businessId}`));
}

export async function connectionSummary(businessId: string) {
  return withTenantContext(businessId, async (tx) => {
    const result = await tx.execute(sql`select c.google_email,c.status,b.time_zone from scheduling.google_calendar_connection c join public.business b on b.id=c.business_id where c.business_id=${businessId}`);
    const locations = await tx.execute(sql`select l.id,l.name,g.calendar_id,g.status,
      (select extract(epoch from max(last_synced_at)) * 1000 from scheduling.calendar_sync c where c.business_id=g.business_id and c.gcal_calendar_id=g.calendar_id) as last_synced_ms,
      exists(select 1 from scheduling.calendar_sync c where c.business_id=g.business_id and c.gcal_calendar_id=g.calendar_id and c.sync_status='failed') as sync_failed
      from scheduling.google_calendar_location g join public.location l on l.id=g.location_id and l.business_id=g.business_id
      where g.business_id=${businessId} order by l.name`);
    const pending = (await periodSyncStates(tx, businessId)).filter((p) => p.status === 'pending');
    return { timeZone: result.rows[0] ? String(result.rows[0].time_zone) : 'UTC', connection: result.rows[0] ? { email: String(result.rows[0].google_email), status: String(result.rows[0].status) } : null,
      locations: locations.rows.map((r) => ({ id: String(r.id), name: String(r.name), calendarId: r.calendar_id === null ? null : String(r.calendar_id), status: String(r.status), syncFailed: r.sync_failed === true, syncing: pending.some((p) => p.locationId === String(r.id)), lastSyncedAt: r.last_synced_ms === null ? null : new Date(Number(r.last_synced_ms)).toISOString() })) };
  });
}

export async function oauthAccessToken(businessId: string): Promise<string> {
  const config = calendarOAuthConfig();
  if (!config) throw new Error('calendar_not_configured');
  const row = await withTenantContext(businessId, async (tx) => (await tx.execute(sql`select status,refresh_token_encrypted
    from scheduling.google_calendar_connection where business_id=${businessId}`)).rows[0]);
  if (row?.status !== 'connected' || !row.refresh_token_encrypted) throw new CalendarReconnectRequired();
  try {
    return (await calendarTokenRequest(config, { grant_type: 'refresh_token', refresh_token: openToken(businessId, String(row.refresh_token_encrypted)) })).access_token;
  } catch (error) {
    if (error instanceof CalendarReconnectRequired) await withTenantContext(businessId, (tx) => tx.execute(sql`
      update scheduling.google_calendar_connection set status='reconnect_required',updated_at=now()
      where business_id=${businessId} and refresh_token_encrypted=${String(row.refresh_token_encrypted)}`));
    throw error;
  }
}

/** A per-run cache; old deletes and new inserts may use different credentials. */
export function calendarTokenResolver(businessId: string, acl = false) {
  const cache = new Map<string, Promise<string>>();
  return async (calendarId: string): Promise<string> => {
    const managed = await withTenantContext(businessId, async (tx) => (await tx.execute(sql`
      select 1 from scheduling.google_calendar_location where business_id=${businessId} and calendar_id=${calendarId}
      union all select 1 from scheduling.google_calendar_employee where business_id=${businessId} and calendar_id=${calendarId}`)).rows.length > 0);
    const key = managed ? 'oauth' : 'legacy';
    if (!cache.has(key)) cache.set(key, managed ? oauthAccessToken(businessId) : getAccessToken(acl ? ACL_SCOPE : undefined));
    return cache.get(key)!;
  };
}
