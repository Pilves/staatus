import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { withTenantContext } from '../../../../db/client';
import { calendarFeed } from '../../../../db/schema/index';
import { hashToken, isValidToken } from '../../../../lib/auth/session';
import { icsCalendar } from '../../../../lib/calendar/ics';
import { staatusLink } from '../../../../lib/calendar/link';
import { requireModuleAccess } from '../../../../lib/modules/access';
import { leftBy } from '../../../../lib/people/left';
import { parseHost } from '../../../../lib/tenant/host';
import { resolveBusinessId } from '../../../../lib/tenant/resolver';
import en from '../../../../messages/en.json';
import et from '../../../../messages/et.json';
import { employeeAccess, type EmployeeAccessError, type OwnerRequest } from '../access';
import { privateEvent } from './private-calendar';

/**
 * The private .ics feed (ADR 0031, §3.5 "Calendar feed"). Each "Add to my
 * calendar" mints a link: a random token whose sha256 is the row, so the
 * database never holds a working link. A person keeps the newest five.
 */
const LINKS_PER_PERSON = 5;

export async function mintFeedLink(request: OwnerRequest): Promise<{ token: string } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const token = randomBytes(32).toString('base64url');
  await withTenantContext(access.businessId, async (tx) => {
    await tx.insert(calendarFeed).values({ businessId: access.businessId, employeeId: access.employeeId, tokenHash: hashToken(token) });
    await tx.execute(sql`
      delete from scheduling.calendar_feed
      where business_id = ${access.businessId} and employee_id = ${access.employeeId}
        and id not in (
          select id from scheduling.calendar_feed
          where business_id = ${access.businessId} and employee_id = ${access.employeeId}
          order by created_at desc, id desc limit ${LINKS_PER_PERSON}
        )
    `);
  });
  return { token };
}

/** How many links the signed-in employee has, for Me's Turn off. */
export async function countFeedLinks(request: OwnerRequest): Promise<{ count: number } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const rows = await withTenantContext(access.businessId, (tx) => tx.select({ id: calendarFeed.id }).from(calendarFeed)
    .where(and(eq(calendarFeed.businessId, access.businessId), eq(calendarFeed.employeeId, access.employeeId))));
  return { count: rows.length };
}

export async function revokeFeedLinks(request: OwnerRequest): Promise<{ ok: true } | { error: EmployeeAccessError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  await withTenantContext(access.businessId, (tx) => tx.delete(calendarFeed)
    .where(and(eq(calendarFeed.businessId, access.businessId), eq(calendarFeed.employeeId, access.employeeId))));
  return { ok: true };
}

/**
 * The feed for a token presented on a tenant host, or null for anything that
 * must look like no feed at all: another tenant's token, a revoked or malformed
 * one, an erased person, someone who has left (ADR 0061), a lost membership,
 * or the module unavailable.
 */
export async function renderFeed(host: string | null, token: string, now = new Date()): Promise<string | null> {
  const parsed = parseHost(host, process.env.APP_ROOT_DOMAIN ?? '');
  if (parsed.kind !== 'tenant' || !isValidToken(token)) return null;
  const businessId = await resolveBusinessId(parsed.subdomain);
  if (!businessId) return null;
  return withTenantContext(businessId, async (tx) => {
    if (requireModuleAccess('scheduling')) return null;
    const [feed] = (await tx.execute(sql`
      select f.id, f.employee_id, b.name as business_name, b.subdomain, u.locale
      from scheduling.calendar_feed f
      join public.employee e on e.id = f.employee_id and e.business_id = f.business_id
      join public.business b on b.id = f.business_id
      left join public."user" u on u.id = e.user_id
      where f.business_id = ${businessId} and f.token_hash = ${hashToken(token)}
        and e.erased_at is null
        and not ${leftBy('e', sql`now()`)}
        and exists (select 1 from public.membership m where m.business_id = e.business_id and m.user_id = e.user_id)
    `)).rows;
    if (!feed) return null;
    // A reader polls hourly or more; one write per ten minutes is enough to show a link is in use.
    await tx.execute(sql`update scheduling.calendar_feed set last_fetched_at = now()
      where id = ${String(feed.id)} and (last_fetched_at is null or last_fetched_at < now() - interval '10 minutes')`);
    const shifts = await tx.execute(sql`
      select s.location_id, s.role_id, extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at, l.name as location_name, r.name as role_name, s.note
      from scheduling.shift s
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      where s.business_id = ${businessId} and a.employee_id = ${String(feed.employee_id)} and p.status = 'published'
        and upper(s.time_range) > ${now.toISOString()}::timestamptz - interval '30 days'
      order by lower(s.time_range), s.id
    `);
    const link = staatusLink(String(feed.subdomain), '/employee/calendar?view=personal');
    // The same name the subscribe link carries, so Apple and Google/Outlook show one calendar name.
    const locale = feed.locale === 'en' ? 'en' : 'et';
    const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeCalendarFeed' });
    return icsCalendar(t('calendarName'), shifts.rows.map((row) => {
      // Same event and slot as the private Google calendar, so both show one shift the same way.
      const { slot, event } = privateEvent(row as Parameters<typeof privateEvent>[0], link);
      return { uid: `${slot}@${parsed.subdomain}.staatus`, start: event.start.dateTime, end: event.end.dateTime, summary: event.summary, description: event.description, url: link };
    }), now);
  });
}
