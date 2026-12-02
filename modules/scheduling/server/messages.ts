import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { business, location, role, type MessageAudience } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { MANAGER_MESSAGE_QUEUE, namedLocale, nextMonthlySend, nextPeriod, type Period } from '@/lib/jobs/manager-message';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { fromLocal } from '@/modules/scheduling/rules/zoned';
import { tenantStaffAccess, inLocationScope, locationScopeSql, type OwnerRequest, type TenantStaffAccess } from './access';

/**
 * Message the team (§3.9). A message is a row and one `manager-message`
 * job with a start time; the worker resolves the audience when it fires.
 * Nothing is delivered inside a request.
 */

const uuid = z.string().regex(uuidPattern);
const audienceInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }).strict(),
  z.object({ kind: z.literal('location'), id: uuid }).strict(),
  z.object({ kind: z.literal('role'), id: uuid }).strict(),
]);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const createInput = z.object({
  audience: audienceInput,
  text: z.string().trim().min(1).max(500),
  // Absent is "send now"; the date and clock are the tenant's wall time.
  sendAt: z.object({ date: isoDateValue, time: clock }).strict().optional(),
  // Monthly until cancelled, first on the next such day and time still ahead.
  repeat: z.object({ day: z.number().int().min(1).max(31), time: clock }).strict().optional(),
}).strict().refine((input) => !(input.sendAt && input.repeat));
const minuteOf = (time: string) => { const [hours, minutes] = time.split(':').map(Number); return hours * 60 + minutes; };

export type MessageSummary = {
  id: string;
  audience: MessageAudience;
  /** The location's or role's name as it is now; null for everyone or a name since removed. */
  audienceName: string | null;
  text: string;
  sendAt: string;
  sentAt: string | null;
  recipientCount: number | null;
  /** A monthly message's day of the month and minute past local midnight; null for a one-off. */
  repeat: { day: number; minute: number } | null;
};

export type MessagesPage = {
  scheduled: MessageSummary[];
  sent: MessageSummary[];
  locations: { id: string; name: string }[];
  roles: { id: string; name: string }[];
  timeZone: string;
  /** The next period's dates for the days-off preset; null when none can be determined. */
  nextPeriod: Period | null;
};

type Row = {
  id: string; audience: MessageAudience; audience_name: string | null; text: string;
  send_at: string; sent_at: string | null; recipient_count: number | null; repeat_day: number | null; repeat_minute: number | null;
};

const summary = (row: Row): MessageSummary => ({
  id: row.id, audience: row.audience, audienceName: row.audience_name, text: row.text,
  sendAt: new Date(row.send_at).toISOString(), sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null,
  recipientCount: row.recipient_count,
  repeat: row.repeat_day !== null && row.repeat_minute !== null ? { day: row.repeat_day, minute: row.repeat_minute } : null,
});

async function listRows(tx: Tx, access: TenantStaffAccess, which: 'scheduled' | 'sent'): Promise<MessageSummary[]> {
  const rows = await tx.execute<Row>(sql`
    select m.id, m.audience, coalesce(l.name, r.name) as audience_name, m.text,
      to_char(m.send_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as send_at,
      to_char(m.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as sent_at, m.recipient_count, m.repeat_day, m.repeat_minute
    from scheduling.manager_message m
    left join public.location l on l.business_id = m.business_id and m.audience->>'kind' = 'location' and l.id::text = m.audience->>'id'
    left join public.role r on r.business_id = m.business_id and m.audience->>'kind' = 'role' and r.id::text = m.audience->>'id'
    where m.business_id = ${access.businessId} and m.cancelled_at is null
      and ${which === 'sent' ? sql`m.sent_at is not null` : sql`m.sent_at is null`}
      and (m.audience->>'kind' <> 'location' or ${locationScopeSql(access, sql`(m.audience->>'id')::uuid`)})
    order by ${which === 'sent' ? sql`m.sent_at desc` : sql`m.send_at asc`}, m.id
    ${which === 'sent' ? sql`limit 20` : sql``}
  `);
  return rows.rows.map(summary);
}

export async function readMessagesPage(request: OwnerRequest): Promise<MessagesPage | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
    const timeZone = tenant?.timeZone ?? 'UTC';
    const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    const locations = await tx.select({ id: location.id, name: location.name }).from(location)
      .where(and(eq(location.businessId, access.businessId), locationScopeSql(access, sql`${location.id}`))).orderBy(location.name, location.id);
    const roles = await tx.select({ id: role.id, name: role.name }).from(role)
      .where(eq(role.businessId, access.businessId)).orderBy(sql`lower(${role.name})`, role.name, role.id);
    return {
      scheduled: await listRows(tx, access, 'scheduled'),
      sent: await listRows(tx, access, 'sent'),
      locations, roles, timeZone,
      nextPeriod: await nextPeriod(tx, access.businessId, access.locationIds, today),
    };
  });
}

/** Writes the row and its job in one transaction; a job can never exist for a message that rolled back. */
export async function createMessage(request: OwnerRequest, input: unknown): Promise<{ message: MessageSummary } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = createInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { audience: chosen, text, sendAt, repeat } = parsed.data;
  if (chosen.kind === 'location' && !inLocationScope(access, chosen.id)) return { error: 'forbidden' };
  // A manager's audience, whatever its kind, stays inside their locations (§3.6).
  const audience: MessageAudience = access.locationIds === 'all' ? chosen : { ...chosen, locationIds: access.locationIds };

  return withTenantContext(access.businessId, async (tx) => {
    if (chosen.kind === 'location') {
      const [owned] = await tx.select({ id: location.id }).from(location).where(and(eq(location.businessId, access.businessId), eq(location.id, chosen.id)));
      if (!owned) return { error: 'unknown_location' };
    }
    if (chosen.kind === 'role') {
      const [owned] = await tx.select({ id: role.id }).from(role).where(and(eq(role.businessId, access.businessId), eq(role.id, chosen.id)));
      if (!owned) return { error: 'unknown_role' };
    }
    const [tenant] = await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, access.businessId));
    const timeZone = tenant?.timeZone ?? 'UTC';
    const now = new Date();
    let at = now;
    if (sendAt) {
      at = fromLocal(sendAt.date, minuteOf(sendAt.time), timeZone);
      if (at.getTime() <= now.getTime()) return { error: 'invalid_request' };
    }
    const every = repeat ? { day: repeat.day, minute: minuteOf(repeat.time) } : null;
    // Days-off dates the text names, as the preset wrote them, move to the next period at every send.
    let preset: Period | null = null;
    if (every) {
      at = nextMonthlySend(every.day, every.minute, timeZone, now);
      const period = await nextPeriod(tx, access.businessId, access.locationIds, new Intl.DateTimeFormat('en-CA', { timeZone }).format(now));
      if (period && namedLocale(text, period)) preset = period;
    }
    const id = randomUUID();
    await tx.execute(sql`
      insert into scheduling.manager_message (id, business_id, author_user_id, audience, text, send_at, repeat_day, repeat_minute, preset_start, preset_end)
      values (${id}, ${access.businessId}, ${access.userId}, ${JSON.stringify(audience)}::jsonb, ${text}, ${at.toISOString()}::timestamptz,
        ${every?.day ?? null}, ${every?.minute ?? null}, ${preset?.startDate ?? null}::date, ${preset?.endDate ?? null}::date)
    `);
    try {
      await enqueueJob(tx, MANAGER_MESSAGE_QUEUE, { businessId: access.businessId, messageId: id }, Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 1000)));
    } catch {
      throw new Error('manager_message_queue_unavailable');
    }
    return { message: { id, audience, audienceName: null, text, sendAt: at.toISOString(), sentAt: null, recipientCount: null, repeat: every } };
  });
}

/**
 * Stops a scheduled send. The row is the guard the job checks, and the queued
 * job itself is dropped so nothing fires for it; a message already sent
 * cannot be taken back and answers `not_found`. A monthly series has one
 * unsent row, so cancelling it ends the series.
 */
export async function cancelMessage(request: OwnerRequest, messageId: string): Promise<{ ok: true } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(messageId)) return { error: 'not_found' };
  return withTenantContext(access.businessId, async (tx) => {
    const cancelled = await tx.execute<{ id: string }>(sql`
      update scheduling.manager_message m set cancelled_at = now()
      where m.business_id = ${access.businessId} and m.id = ${messageId} and m.sent_at is null and m.cancelled_at is null
        and (m.audience->>'kind' <> 'location' or ${locationScopeSql(access, sql`(m.audience->>'id')::uuid`)})
      returning m.id
    `);
    if (!cancelled.rows[0]) return { error: 'not_found' };
    await tx.execute(sql`
      delete from pgboss.job where name = ${MANAGER_MESSAGE_QUEUE} and state = 'created'
        and data->>'businessId' = ${access.businessId} and data->>'messageId' = ${messageId}
    `);
    return { ok: true };
  });
}
