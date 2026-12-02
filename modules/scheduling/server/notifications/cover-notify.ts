import { createTranslator } from 'next-intl';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../../db/tx';
import { notifyUsers } from '../../../../lib/notifications/enqueue';
import { personName } from '../../../../lib/people/person-name';
import { localParts } from '../../rules/zoned';
import { clock, managerUserIds } from './request-notify';
import en from '../../../../messages/en.json';
import et from '../../../../messages/et.json';

/**
 * Notifications for Ask to cover (ADR 0068), in the caller's
 * transaction: the `notification_log` rows and their delivery jobs commit with
 * the request's own change or not at all, and delivery is always the queued
 * job, never inline (§3.7). They ride the person's "swaps" row of choices,
 * as every request event does (`categoryFor`).
 *
 * - `cover_requested`, `cover_withdrawn`, `cover_confirmed` and `cover_closed`
 *   go to the person asked; `cover_closed` is a publish that could not carry
 *   the request to its shift in the new version.
 * - `cover_accepted` and `cover_declined` go to the shift's managers: every
 *   owner and the location's managers, as for a swap.
 *
 * The payload names the shift, never a person: the managers' delivery text
 * carries the name, and their bell reads it from the request, so an erased
 * person reads as anonymised (§2.5).
 */
export type CoverEvent = 'cover_requested' | 'cover_accepted' | 'cover_declined' | 'cover_withdrawn' | 'cover_confirmed' | 'cover_closed';

export const coverEvents: readonly CoverEvent[] = ['cover_requested', 'cover_accepted', 'cover_declined', 'cover_withdrawn', 'cover_confirmed', 'cover_closed'];

const toManagers = (event: CoverEvent) => event === 'cover_accepted' || event === 'cover_declined';

/**
 * Tells the people `event` names. `actorUserId` is whoever caused it and is
 * never told of their own action (a manager who is also the person asked).
 */
export async function notifyCover(tx: Tx, businessId: string, requestIds: string[], event: CoverEvent, actorUserId: string | null): Promise<void> {
  if (requestIds.length === 0) return;
  const { rows } = await tx.execute(sql`
    select r.id, r.shift_id, s.location_id, e.user_id, e.first_name, e.last_name,
      extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
      l.name as location_name, ro.name as role_name, b.time_zone
    from scheduling.cover_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    join public.location l on l.id = s.location_id and l.business_id = s.business_id
    join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
    join public.business b on b.id = r.business_id
    join public.employee e on e.id = r.employee_id and e.business_id = r.business_id
    where r.business_id = ${businessId} and r.id = any(${sql.param(requestIds)}::uuid[])
    order by r.id
  `);
  for (const row of rows) {
    const timeZone = String(row.time_zone);
    const start = new Date(Number(row.starts_at) * 1000);
    const end = new Date(Number(row.ends_at) * 1000);
    const payload = {
      coverRequestId: String(row.id),
      shiftId: String(row.shift_id),
      date: localParts(start, timeZone).date,
      startTime: clock(start, timeZone),
      endTime: clock(end, timeZone),
      locationName: String(row.location_name),
      roleName: String(row.role_name),
    };
    const recipients = toManagers(event)
      ? await managerUserIds(tx, businessId, String(row.location_id))
      : row.user_id == null ? [] : [String(row.user_id)];
    const name = personName({ firstName: String(row.first_name), lastName: String(row.last_name) });
    await notifyUsers(tx, {
      businessId, event, payload,
      userIds: recipients.filter((id) => id !== actorUserId),
      text: (locale) => {
        const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeNotifications' });
        const facts = { event: t(`event_${event}`), location: payload.locationName, role: payload.roleName, date: payload.date, from: payload.startTime, to: payload.endTime };
        if (toManagers(event)) return t('telegramCoverAnswer', { ...facts, name });
        return t(event === 'cover_requested' ? 'telegramCoverAsked' : 'telegramCover', facts);
      },
    });
  }
}
