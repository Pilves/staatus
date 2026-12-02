import { asc, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { db, pool, withTenantContext } from '../../db/client';
import { business } from '../../db/schema';
import en from '../../messages/en.json';
import et from '../../messages/et.json';
import { localParts } from '../../modules/scheduling/rules/zoned';
import { enqueueNotification } from '../notifications/enqueue';

const SCAN_INTERVAL_MS = 5 * 60 * 1000;

type Due = {
  id: string; shift_id: string; user_id: string; locale: string | null;
  notification_channel: string; notification_preferences: unknown; telegram_chat_id: number | null;
  starts_at: string; ends_at: string; location_name: string; role_name: string; time_zone: string;
};

const clock = (at: Date, timeZone: string) => {
  const { minutes } = localParts(at, timeZone);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

/**
 * Shift reminders (§3.7). Every five minutes, per business: each
 * published, current-version shift that starts within the holder's chosen
 * lead time and has not been reminded gets one notification through the
 * person's "Shift reminders" channels, and the assignment is stamped in the
 * same transaction, so a rerun or a second worker never repeats it. A shift
 * that already started is skipped, not sent late.
 *
 * `business` is the tenant root without RLS; every read and the stamp happen
 * inside that tenant's own context, one transaction per business.
 */
export async function runShiftReminderScan(): Promise<number> {
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));
  let sent = 0;
  for (const { id } of businesses) {
    if (pool.ending) break;
    try {
      sent += await withTenantContext(id, async (tx) => {
        const { rows: due } = await tx.execute<Due>(sql`
          select a.id, s.id as shift_id, u.id as user_id, u.locale, u.notification_channel, u.notification_preferences, u.telegram_chat_id,
            lower(s.time_range)::text as starts_at, upper(s.time_range)::text as ends_at,
            l.name as location_name, r.name as role_name, b.time_zone
          from scheduling.shift_assignment a
          join scheduling.shift s on s.id = a.shift_id and s.business_id = a.business_id
          join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
          join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
          join public."user" u on u.id = e.user_id
          join public.location l on l.id = s.location_id and l.business_id = s.business_id
          join public.role r on r.id = s.role_id and r.business_id = s.business_id
          join public.business b on b.id = a.business_id
          where a.business_id = ${id} and a.reminded_at is null and p.status = 'published' and e.erased_at is null
            and u.shift_reminder_minutes is not null
            and lower(s.time_range) > now()
            and lower(s.time_range) <= now() + make_interval(mins => u.shift_reminder_minutes)
          order by lower(s.time_range), a.id
          for update of a skip locked
        `);
        if (due.length === 0) return 0;
        await tx.execute(sql`update scheduling.shift_assignment set reminded_at = now() where id = any(${sql.param(due.map((row) => row.id))}::uuid[])`);
        for (const row of due) {
          const locale = row.locale === 'en' ? 'en' : 'et';
          const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeNotifications' });
          const start = new Date(row.starts_at);
          const end = new Date(row.ends_at);
          const payload = {
            shiftId: row.shift_id, date: localParts(start, row.time_zone).date,
            startTime: clock(start, row.time_zone), endTime: clock(end, row.time_zone),
            locationName: row.location_name, roleName: row.role_name,
          };
          await enqueueNotification(tx, {
            businessId: id, event: 'shift_reminder', payload,
            account: { userId: row.user_id, notificationChannel: row.notification_channel, notificationPreferences: row.notification_preferences, telegramChatId: row.telegram_chat_id },
            text: t('telegramReminder', {
              event: t('event_shift_reminder'), location: payload.locationName, role: payload.roleName,
              date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: row.time_zone }).format(start),
              from: payload.startTime, to: payload.endTime,
            }),
          });
        }
        return due.length;
      });
    } catch {
      if (pool.ending) break;
      process.stderr.write(`shift_reminder_scan_failed business=${id}\n`);
    }
  }
  return sent;
}

/** Once at start (a redeploy must not miss a tick) and then every five minutes; unref'd so shutdown never waits on it. */
export function startShiftReminderScans(): void {
  const scan = () => void runShiftReminderScan().catch(() => process.stderr.write('shift_reminder_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
