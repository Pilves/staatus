import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import en from '@/messages/en.json';
import et from '@/messages/et.json';
import { oauthAccessToken } from './connection';
import { insertAclReader, deleteAclReader } from '@/lib/calendar/acl';
import { staatusLink } from '@/lib/calendar/link';
import { googleColorId } from '@/lib/people/person-color';
import { leftBy } from '@/lib/people/left';
import { enqueueJob } from '@/lib/jobs/enqueue';
import type { TenantTransaction } from '@/lib/jobs/enqueue';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const API = 'https://www.googleapis.com/calendar/v3';
async function google(token: string, path: string, method: string, body?: unknown) {
  try {
    return await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
  } catch { throw new Error('private_calendar_request_failed'); }
}

/**
 * New versions have new shift IDs. Stable slots preserve unchanged Google events across publishes.
 * `useDefault` reminders: a new calendar has none, so events stay silent until the employee
 * sets reminders on this calendar in Google. Changing the event body re-patches every event once.
 * `colorId` is in the body only for a person with a colour, so everyone else's
 * fingerprints, and any colour they set by hand in Google, stay as they were. The shift's
 * note leads the description only where there is one, for the same reason;
 * only this calendar and the feed carry it, never a team calendar colleagues read.
 */
export function privateEvent(row: { location_id: unknown; role_id: unknown; starts_at: unknown; ends_at: unknown; location_name: unknown; role_name: unknown; color?: unknown; note?: unknown }, link?: string) {
  const start = new Date(Number(row.starts_at) * 1000).toISOString();
  const end = new Date(Number(row.ends_at) * 1000).toISOString();
  const slot = digest(JSON.stringify([row.location_id, row.role_id, start, end]));
  const note = typeof row.note === 'string' ? row.note : null;
  const event = { summary: `${String(row.role_name)} — ${String(row.location_name)}`,
    start: { dateTime: start }, end: { dateTime: end }, attendees: [], reminders: { useDefault: true },
    description: note ? [note, link].filter(Boolean).join('\n\n') : link };
  const colorId = googleColorId(typeof row.color === 'string' ? row.color : null);
  const body = colorId === null ? event : { ...event, colorId };
  return { slot, event: body, colorId, fingerprint: digest(JSON.stringify(body)) };
}

async function state(businessId: string, employeeId: string) {
  return withTenantContext(businessId, async (tx) => (await tx.execute(sql`
    select e.calendar_mode,e.gcal_email,e.erased_at,${leftBy('e', sql`now()`)} as has_left,b.name as business_name,b.time_zone,b.subdomain,u.locale,
      exists(select 1 from public.membership m where m.business_id=e.business_id and m.user_id=e.user_id) as member,
      g.calendar_id,g.granted_email,g.status,g.sync_status,
      (select lower(c.google_email) from scheduling.google_calendar_connection c where c.business_id=e.business_id) as owner_account
    from public.employee e join public.business b on b.id=e.business_id
    left join public."user" u on u.id=e.user_id
    left join scheduling.google_calendar_employee g on g.employee_id=e.id and g.business_id=e.business_id
    where e.business_id=${businessId} and e.id=${employeeId}`)).rows[0]);
}
const wantedEmail = (row: Awaited<ReturnType<typeof state>>) => row?.calendar_mode === 'own' && row.erased_at === null && row.has_left === false && row.member && row.gcal_email
  ? String(row.gcal_email) : null;

/** Current state is read again on every job, including mode changes, address changes and erasure. */
export async function syncPrivateCalendar(businessId: string, employeeId: string): Promise<void> {
  await withTenantContext(businessId, (tx) => tx.execute(sql`
    insert into scheduling.google_calendar_employee (business_id,employee_id)
    select e.business_id,e.id from public.employee e join scheduling.google_calendar_connection c on c.business_id=e.business_id
    where e.business_id=${businessId} and e.id=${employeeId} and e.calendar_mode='own' and e.erased_at is null and not ${leftBy('e', sql`now()`)}
    on conflict do nothing`));
  const before = await state(businessId, employeeId);
  if (!before?.status) return; // The owner must connect Google before a private calendar can be created.
  const claimed = await withTenantContext(businessId, (tx) => tx.execute(sql`
    update scheduling.google_calendar_employee set sync_status='running',started_at=now()
    where business_id=${businessId} and employee_id=${employeeId}
      and (sync_status<>'running' or started_at<now()-interval '15 minutes') returning employee_id`));
  if (!claimed.rows.length) throw new Error('private_calendar_sync_locked');
  try {
    let current = await state(businessId, employeeId);
    let calendarId = current?.calendar_id ? String(current.calendar_id) : null;
    if (!calendarId && !wantedEmail(current)) {
      await finish(businessId, employeeId, 'idle'); return;
    }
    const token = await oauthAccessToken(businessId);
    if (!calendarId) {
      if (current?.status === 'creating' || current?.status === 'uncertain') {
        await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='uncertain'
          where business_id=${businessId} and employee_id=${employeeId}`));
        throw new Error('private_calendar_creation_uncertain');
      }
      await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='creating',updated_at=now()
        where business_id=${businessId} and employee_id=${employeeId}`));
      try {
        const locale = current?.locale === 'en' ? 'en' : 'et';
        const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeCalendar' });
        const response = await google(token, '/calendars', 'POST', {
          summary: t('privateCalendarName', { business: String(current?.business_name) }),
          timeZone: String(current?.time_zone),
        });
        if (response.status >= 400 && response.status < 500) {
          await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='failed'
            where business_id=${businessId} and employee_id=${employeeId}`));
          throw new Error('private_calendar_creation_rejected');
        }
        const parsed = z.object({ id: z.string().min(1) }).safeParse(await response.json().catch(() => null));
        if (!response.ok || !parsed.success) throw new Error('private_calendar_creation_uncertain');
        calendarId = parsed.data.id;
        await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee
          set calendar_id=${calendarId},status='ready',updated_at=now() where business_id=${businessId} and employee_id=${employeeId}`));
      } catch {
        await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='uncertain'
          where business_id=${businessId} and employee_id=${employeeId} and status='creating'`));
        throw new Error('private_calendar_creation_failed');
      }
    }
    current = await state(businessId, employeeId);
    const email = wantedEmail(current);
    // The connected account owns this calendar: Google refuses to make it a reader of
    // its own calendar, and it already sees everything, so sharing with it is a no-op.
    const owner = current?.owner_account ? String(current.owner_account) : null;
    const share = (address: string) => (address.toLowerCase() === owner ? Promise.resolve() : insertAclReader(token, calendarId!, address));
    const unshare = (address: string) => (address.toLowerCase() === owner ? Promise.resolve() : deleteAclReader(token, calendarId!, address));
    // Revoke before writing any new shifts or granting a replacement address.
    if (current?.granted_email && current.granted_email !== email) {
      await unshare(String(current.granted_email));
      await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set granted_email=null
        where business_id=${businessId} and employee_id=${employeeId}`));
    }
    const snapshot = await withTenantContext(businessId, async (tx) => {
      const desired = email ? await tx.execute(sql`
        select s.location_id,s.role_id,extract(epoch from lower(s.time_range)) as starts_at,
          extract(epoch from upper(s.time_range)) as ends_at,l.name as location_name,r.name as role_name,e.color,s.note
        from scheduling.shift s join scheduling.schedule_period p on p.id=s.period_id and p.business_id=s.business_id
        join scheduling.shift_assignment a on a.shift_id=s.id and a.business_id=s.business_id
        join public.employee e on e.id=a.employee_id and e.business_id=a.business_id
        join public.location l on l.id=s.location_id and l.business_id=s.business_id
        join public.role r on r.id=s.role_id and r.business_id=s.business_id
        where s.business_id=${businessId} and a.employee_id=${employeeId} and p.status='published'
        order by lower(s.time_range),s.id`) : { rows: [] };
      const existing = await tx.execute(sql`select slot,event_id,fingerprint,color_id from scheduling.employee_calendar_event
        where business_id=${businessId} and employee_id=${employeeId}`);
      const link = staatusLink(String(current?.subdomain), '/employee/calendar?view=personal');
      return { desired: desired.rows.map((r) => privateEvent(r as Parameters<typeof privateEvent>[0], link)), existing: existing.rows };
    });
    const existing = new Map(snapshot.existing.map((row) => [String(row.slot), row]));
    const base = `/calendars/${encodeURIComponent(calendarId)}/events`;
    const wanted = new Set(snapshot.desired.map((row) => row.slot));
    for (const item of snapshot.desired) {
      const old = existing.get(item.slot);
      if (old?.fingerprint === item.fingerprint) continue;
      // Reserve a client-assigned ID before the POST. Retrying an ambiguous request
      // reuses it; a shift removed and later restored gets a fresh ID, avoiding Google tombstones.
      const eventId = old ? String(old.event_id) : randomUUID().replaceAll('-', '');
      if (!old) await withTenantContext(businessId, (tx) => tx.execute(sql`
        insert into scheduling.employee_calendar_event (business_id,employee_id,slot,event_id,fingerprint)
        values (${businessId},${employeeId},${item.slot},${eventId},'')`));
      const creating = !old || old.fingerprint === '';
      // Clears only a colour this app set; one picked by hand in Google is never touched.
      const patch = item.colorId === null && old?.color_id ? { ...item.event, colorId: null } : item.event;
      let response = await google(token, creating ? `${base}?sendUpdates=none` : `${base}/${eventId}?sendUpdates=none`,
        creating ? 'POST' : 'PATCH', creating ? { id: eventId, ...item.event } : patch);
      if (creating && response.status === 409) response = await google(token, `${base}/${eventId}?sendUpdates=none`, 'PATCH', item.event);
      if (!response.ok) throw new Error('private_calendar_event_failed');
      await withTenantContext(businessId, (tx) => tx.execute(sql`insert into scheduling.employee_calendar_event (business_id,employee_id,slot,event_id,fingerprint,color_id)
        values (${businessId},${employeeId},${item.slot},${eventId},${item.fingerprint},${item.colorId})
        on conflict (business_id,employee_id,slot) do update set event_id=excluded.event_id,fingerprint=excluded.fingerprint,color_id=excluded.color_id`));
    }
    for (const old of snapshot.existing) {
      if (wanted.has(String(old.slot))) continue;
      const response = await google(token, `${base}/${encodeURIComponent(String(old.event_id))}?sendUpdates=none`, 'DELETE');
      if (!response.ok && response.status !== 404 && response.status !== 410) throw new Error('private_calendar_event_failed');
      await withTenantContext(businessId, (tx) => tx.execute(sql`delete from scheduling.employee_calendar_event
        where business_id=${businessId} and employee_id=${employeeId} and slot=${String(old.slot)}`));
    }
    current = await state(businessId, employeeId);
    if (wantedEmail(current) !== email) throw new Error('private_calendar_preference_changed');
    if (email && current?.granted_email !== email) {
      // Persist the intended grant first, so a crash after Google accepts can still revoke it later.
      await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set granted_email=${email},status='failed'
        where business_id=${businessId} and employee_id=${employeeId}`));
      try { await share(email); }
      catch {
        // Retain the possible grant for cleanup; the next retry must retry sharing too.
        await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='failed'
          where business_id=${businessId} and employee_id=${employeeId}`));
        throw new Error('private_calendar_share_failed');
      }
    } else if (email && current?.status === 'failed') {
      await share(email);
    }
    // Recheck both initial sharing and a retry of an ambiguous ACL request.
    const after = await state(businessId, employeeId);
    if (wantedEmail(after) !== email) {
      if (email) {
        await unshare(email);
        await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set granted_email=null
          where business_id=${businessId} and employee_id=${employeeId}`));
      }
      throw new Error('private_calendar_preference_changed');
    }
    await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set status='ready'
      where business_id=${businessId} and employee_id=${employeeId}`));
    await finish(businessId, employeeId, 'idle');
  } catch {
    await finish(businessId, employeeId, 'failed');
    throw new Error('private_calendar_sync_failed');
  }
}
async function finish(businessId: string, employeeId: string, status: 'idle' | 'failed') {
  await withTenantContext(businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_employee set sync_status=${status},updated_at=now()
    where business_id=${businessId} and employee_id=${employeeId}`));
}

/** A publish can remove the employee's final shift, so include retained calendars as well as current assignments. */
export async function enqueuePrivateCalendarSyncs(tx: TenantTransaction, businessId: string) {
  const employees = await tx.execute(sql`select e.id from public.employee e
    where e.business_id=${businessId} and (e.calendar_mode='own' or exists(select 1 from scheduling.google_calendar_employee g where g.business_id=e.business_id and g.employee_id=e.id))`);
  for (const row of employees.rows) await enqueueJob(tx, 'scheduling-calendar-access', { businessId, employeeId: String(row.id) });
}
