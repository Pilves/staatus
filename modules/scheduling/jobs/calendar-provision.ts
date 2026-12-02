import type { PgBoss } from 'pg-boss';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { oauthAccessToken, PROVISION_QUEUE } from '../server/calendar/connection';
import { enqueueCalendarSync } from './scheduling-publish';
import { leftBy } from '@/lib/people/left';
import { enqueueCalendarAccess } from '@/lib/jobs/calendar-access';

const payload = z.object({ businessId: z.string().uuid(), locationId: z.string().uuid() }).strict();
export async function provisionCalendar(job: z.infer<typeof payload>): Promise<void> {
  const token = await oauthAccessToken(job.businessId);
  const claimed = await withTenantContext(job.businessId, async (tx) => {
    const known = (await tx.execute(sql`select calendar_id from scheduling.google_calendar_location where business_id=${job.businessId} and location_id=${job.locationId} and status='creating' and calendar_id is not null`)).rows[0];
    if (known) return { calendar_id: String(known.calendar_id) };
    const { rows } = await tx.execute(sql`update scheduling.google_calendar_location set status='creating',updated_at=now()
      where business_id=${job.businessId} and location_id=${job.locationId} and status in ('queued','failed') returning location_id`);
    if (!rows.length) {
      await tx.execute(sql`update scheduling.google_calendar_location set status='uncertain',updated_at=now()
        where business_id=${job.businessId} and location_id=${job.locationId} and status='creating' and updated_at < now()-interval '2 minutes'`);
      const current = await tx.execute(sql`select status from scheduling.google_calendar_location where business_id=${job.businessId} and location_id=${job.locationId}`);
      if (current.rows[0]?.status === 'creating') throw new Error('calendar_creation_in_progress');
      return null;
    }
    return (await tx.execute(sql`select l.name,b.time_zone,l.gcal_calendar_id from public.location l join public.business b on b.id=l.business_id
      where l.business_id=${job.businessId} and l.id=${job.locationId}`)).rows[0];
  });
  if (!claimed) return;
  let calendarId = 'calendar_id' in claimed ? String(claimed.calendar_id) : null;
  try {
    if (!calendarId) {
      if (claimed.gcal_calendar_id) throw new Error('calendar_already_configured');
      const response = await fetch('https://www.googleapis.com/calendar/v3/calendars', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: `Staatus — ${String(claimed.name)}`, timeZone: String(claimed.time_zone) }), signal: AbortSignal.timeout(10_000) });
      if (response.status >= 400 && response.status < 500) {
        await withTenantContext(job.businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_location set status='failed',updated_at=now() where business_id=${job.businessId} and location_id=${job.locationId} and status='creating'`));
        throw new Error('calendar_creation_rejected');
      }
      const data = z.object({ id: z.string().min(1) }).safeParse(await response.json().catch(() => null));
      if (!response.ok || !data.success) throw new Error('calendar_creation_failed');
      calendarId = data.data.id;
      // Save the known result before any queue operation. A retry only finishes activation.
      await withTenantContext(job.businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_location set calendar_id=${calendarId},updated_at=now() where business_id=${job.businessId} and location_id=${job.locationId}`));
    }
    await withTenantContext(job.businessId, async (tx) => {
      await tx.execute(sql`update scheduling.google_calendar_location set calendar_id=${calendarId},status='ready',updated_at=now()
        where business_id=${job.businessId} and location_id=${job.locationId}`);
      const changed = await tx.execute(sql`update public.location set gcal_calendar_id=${calendarId}
        where business_id=${job.businessId} and id=${job.locationId} and gcal_calendar_id is null returning id`);
      if (!changed.rows.length) throw new Error('calendar_location_changed');
      const periods = await tx.execute(sql`select id from scheduling.schedule_period where business_id=${job.businessId} and location_id=${job.locationId} and status='published'`);
      for (const p of periods.rows) await enqueueCalendarSync(tx, { businessId: job.businessId, periodId: String(p.id) });
      const employees = await tx.execute(sql`select e.id from public.employee e join public.employee_location el on el.employee_id=e.id and el.business_id=e.business_id
        where e.business_id=${job.businessId} and el.location_id=${job.locationId} and e.calendar_mode='team' and e.erased_at is null and not ${leftBy('e', sql`now()`)}`);
      for (const e of employees.rows) await enqueueCalendarAccess(tx, job.businessId, String(e.id), true);
    });
  } catch {
    if (calendarId) throw new Error('calendar_activation_failed');
    // Calendar creation has no idempotency key. Never retry a possibly successful POST.
    await withTenantContext(job.businessId, (tx) => tx.execute(sql`update scheduling.google_calendar_location set status='uncertain',updated_at=now()
      where business_id=${job.businessId} and location_id=${job.locationId} and status='creating'`));
    throw new Error('calendar_creation_uncertain');
  }
}
export async function registerCalendarProvisionHandler(boss: PgBoss) {
  await boss.work(PROVISION_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
    for (const job of jobs) {
      const parsed = payload.safeParse(job.data);
      if (parsed.success) await provisionCalendar(parsed.data);
    }
  });
}
