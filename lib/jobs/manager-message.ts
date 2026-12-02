import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '@/db/client';
import { business, type MessageAudience } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { inLocationScope, userStaffAuthority } from '@/lib/auth/tenant-access';
import { formatDateRange } from '@/lib/i18n/dates';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { enqueueNotification } from '@/lib/notifications/enqueue';
import { fromLocal, localParts } from '@/modules/scheduling/rules/zoned';

export const MANAGER_MESSAGE_QUEUE = 'manager-message';

const payloadSchema = z.object({ businessId: z.string().uuid(), messageId: z.string().uuid() }).strict();

type Recipient = {
  user_id: string; notification_channel: string; notification_preferences: unknown; telegram_chat_id: number | null;
};

export type Period = { startDate: string; endDate: string };

/**
 * The period the days-off preset names: the first one after `today` that has
 * no published version, else the range after the last period, else nothing.
 * `locationIds` is the writer's scope, `'all'` for an owner.
 */
export async function nextPeriod(tx: Tx, businessId: string, locationIds: string[] | 'all', today: string): Promise<Period | null> {
  const scope = locationIds === 'all' ? sql`true` : sql`p.location_id = any(${sql.param(locationIds)}::uuid[])`;
  const [unpublished] = (await tx.execute<{ start_date: string; end_date: string }>(sql`
    select to_char(p.start_date, 'YYYY-MM-DD') as start_date, to_char(p.end_date, 'YYYY-MM-DD') as end_date
    from scheduling.schedule_period p
    where p.business_id = ${businessId} and ${scope} and p.start_date > ${today}::date
      and not exists (
        select 1 from scheduling.schedule_period q
        where q.business_id = p.business_id and q.location_id = p.location_id
          and q.start_date = p.start_date and q.end_date = p.end_date and q.status in ('published', 'superseded'))
    order by p.start_date, p.id limit 1
  `)).rows;
  if (unpublished) return { startDate: unpublished.start_date, endDate: unpublished.end_date };
  const [last] = (await tx.execute<{ start_date: string; end_date: string }>(sql`
    select to_char(p.end_date + 1, 'YYYY-MM-DD') as start_date,
      to_char(p.end_date + 1 + (p.end_date - p.start_date), 'YYYY-MM-DD') as end_date
    from scheduling.schedule_period p
    where p.business_id = ${businessId} and ${scope}
    order by p.end_date desc, p.start_date desc, p.id limit 1
  `)).rows;
  return last ? { startDate: last.start_date, endDate: last.end_date } : null;
}

/** The language whose date form `text` names `period` in, as the preset wrote it; null when it does not. */
export function namedLocale(text: string, period: Period): 'en' | 'et' | null {
  return (['en', 'et'] as const).find((locale) => text.includes(formatDateRange(locale, period.startDate, period.endDate))) ?? null;
}

/**
 * The first monthly send after `after`: `day` of the month at
 * `minute` past midnight in the business's zone, so 09:00 stays 09:00 across a
 * clock change, and on the last day of a month too short for `day`.
 */
export function nextMonthlySend(day: number, minute: number, timeZone: string, after: Date): Date {
  const [year, month] = localParts(after, timeZone).date.split('-').map(Number);
  const occurrence = (offset: number) => {
    const first = new Date(Date.UTC(year, month - 1 + offset, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return fromLocal(`${first.toISOString().slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`, minute, timeZone);
  };
  const thisMonth = occurrence(0);
  return thisMonth > after ? thisMonth : occurrence(1);
}

/**
 * Who a message reaches, read when it is sent rather than when it was
 * written: someone who joined since is included, someone erased since is not.
 * An employee without a login has nowhere to be notified and is dropped by
 * the join, like a publish. `locationIds` is a manager's scope at the time of
 * writing; an owner's message carries none and reaches the whole tenant.
 */
export async function resolveRecipients(tx: Tx, businessId: string, audience: MessageAudience): Promise<Recipient[]> {
  const scope = audience.locationIds
    ? sql`and exists (select 1 from public.employee_location el where el.employee_id = e.id and el.business_id = e.business_id and el.location_id = any(${sql.param(audience.locationIds)}::uuid[]))`
    : sql``;
  const who = audience.kind === 'location'
    ? sql`and exists (select 1 from public.employee_location el where el.employee_id = e.id and el.business_id = e.business_id and el.location_id = ${audience.id})`
    : audience.kind === 'role'
      ? sql`and exists (select 1 from public.employee_role er where er.employee_id = e.id and er.business_id = e.business_id and er.role_id = ${audience.id})`
      : sql``;
  return (await tx.execute<Recipient>(sql`
    select distinct u.id as user_id, u.notification_channel, u.notification_preferences, u.telegram_chat_id
    from public.employee e
    join public."user" u on u.id = e.user_id
    where e.business_id = ${businessId} and e.erased_at is null ${who} ${scope}
    order by u.id
  `)).rows;
}

/**
 * Whether a monthly message's author still holds authority over its audience,
 *by the same rule a request is held to: a member who is the
 * owner, or a manager whose locations today cover every location the message
 * was scoped to. An owner's message reaches the whole business, which no
 * manager covers.
 */
async function authorStillCovers(businessId: string, authorUserId: string | null, audience: MessageAudience): Promise<boolean> {
  if (!authorUserId) return false;
  const access = await userStaffAuthority(authorUserId, businessId);
  if ('error' in access) return false;
  if (access.locationIds === 'all') return true;
  if (!audience.locationIds) return false;
  return audience.locationIds.every((id) => inLocationScope(access, id)) && (audience.kind !== 'location' || inLocationScope(access, audience.id));
}

type Claimed = {
  author_user_id: string | null; audience: MessageAudience; text: string; send_at: string;
  repeat_day: number | null; repeat_minute: number | null; preset_start: string | null; preset_end: string | null;
};

/**
 * Sends one manager message. Claiming `sent_at` and writing every
 * recipient's notification happen in one tenant transaction: a retry after a
 * partial failure finds nothing claimed and starts over, never a second copy.
 * A cancelled or already sent message returns without touching anything.
 * A monthly message writes its next send's row and job in the same
 * transaction, so a retry never adds a second one either. A series whose
 * author no longer holds the authority to send it ends instead: cancelled,
 * nothing sent and nothing after it. That is read before the send's
 * transaction, as a request reads it, so the transaction never waits on a
 * second connection.
 */
export async function deliverManagerMessage(data: unknown): Promise<void> {
  const { businessId, messageId } = payloadSchema.parse(data);
  const [series] = (await withTenantContext(businessId, (tx) => tx.execute<{ author_user_id: string | null; audience: MessageAudience }>(sql`
    select author_user_id, audience from scheduling.manager_message
    where business_id = ${businessId} and id = ${messageId} and repeat_day is not null and sent_at is null and cancelled_at is null
  `))).rows;
  const withdrawn = series ? !(await authorStillCovers(businessId, series.author_user_id, series.audience)) : false;
  await withTenantContext(businessId, async (tx) => {
    if (withdrawn) {
      await tx.execute(sql`
        update scheduling.manager_message set cancelled_at = now()
        where business_id = ${businessId} and id = ${messageId} and sent_at is null and cancelled_at is null
      `);
      return;
    }
    const claimed = await tx.execute<Claimed>(sql`
      update scheduling.manager_message set sent_at = now()
      where business_id = ${businessId} and id = ${messageId} and sent_at is null and cancelled_at is null
      returning author_user_id, audience, text, send_at, repeat_day, repeat_minute,
        to_char(preset_start, 'YYYY-MM-DD') as preset_start, to_char(preset_end, 'YYYY-MM-DD') as preset_end
    `);
    const message = claimed.rows[0];
    if (!message) return;
    let { text } = message;
    let preset = message.preset_start && message.preset_end ? { startDate: message.preset_start, endDate: message.preset_end } : null;
    const repeat = message.repeat_day !== null && message.repeat_minute !== null ? { day: message.repeat_day, minute: message.repeat_minute } : null;
    const [tenant] = repeat ? await tx.select({ timeZone: business.timeZone }).from(business).where(eq(business.id, businessId)) : [];
    const timeZone = tenant?.timeZone ?? 'UTC';
    // A repeating days-off reminder names the period that is next when it goes
    // out. Dates that would overflow the 500 characters stay as they were.
    if (repeat && preset) {
      const locale = namedLocale(text, preset);
      const next = locale && await nextPeriod(tx, businessId, message.audience.locationIds ?? 'all', localParts(new Date(), timeZone).date);
      const moved = locale && next ? text.replaceAll(formatDateRange(locale, preset.startDate, preset.endDate), formatDateRange(locale, next.startDate, next.endDate)) : text;
      if (next && moved.trim().length <= 500) { text = moved; preset = next; }
    }
    const recipients = await resolveRecipients(tx, businessId, message.audience);
    for (const recipient of recipients) {
      await enqueueNotification(tx, {
        businessId, event: 'manager_message', payload: { messageId, text }, text,
        account: {
          userId: recipient.user_id, notificationChannel: recipient.notification_channel,
          notificationPreferences: recipient.notification_preferences, telegramChatId: recipient.telegram_chat_id,
        },
      });
    }
    await tx.execute(sql`
      update scheduling.manager_message
      set recipient_count = ${recipients.length}, text = ${text}, preset_start = ${preset?.startDate ?? null}::date, preset_end = ${preset?.endDate ?? null}::date
      where business_id = ${businessId} and id = ${messageId}
    `);
    if (!repeat) return;
    // From the later of this send's own time and now, so a late run never schedules one already past.
    const now = new Date();
    const at = nextMonthlySend(repeat.day, repeat.minute, timeZone, new Date(Math.max(now.getTime(), new Date(message.send_at).getTime())));
    const nextId = randomUUID();
    await tx.execute(sql`
      insert into scheduling.manager_message (id, business_id, author_user_id, audience, text, send_at, repeat_day, repeat_minute, preset_start, preset_end)
      values (${nextId}, ${businessId}, ${message.author_user_id}, ${JSON.stringify(message.audience)}::jsonb, ${text}, ${at.toISOString()}::timestamptz,
        ${repeat.day}, ${repeat.minute}, ${preset?.startDate ?? null}::date, ${preset?.endDate ?? null}::date)
    `);
    await enqueueJob(tx, MANAGER_MESSAGE_QUEUE, { businessId, messageId: nextId }, Math.ceil((at.getTime() - now.getTime()) / 1000));
  });
}

export async function registerManagerMessageHandler(boss: PgBoss): Promise<void> {
  await boss.work(MANAGER_MESSAGE_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
    for (const job of jobs) {
      const payload = payloadSchema.safeParse(job.data);
      if (!payload.success) { process.stderr.write(`${MANAGER_MESSAGE_QUEUE} invalid_payload\n`); continue; }
      await deliverManagerMessage(payload.data);
    }
  });
}
