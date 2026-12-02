/**
 * Corrects a tenant whose shifts were entered on Europe/Tallinn wall-clock time
 * although the business is somewhere else (issue , ADR 0033). Runbook:
 * the project documentation Run by the owner, never by CI or a
 * deploy, and never as a migration.
 *
 * Before `business.time_zone` existed every tenant ran on Tallinn time, so an
 * owner in Amsterdam who typed 07:00 stored 07:00 Tallinn (06:00 Amsterdam).
 * This reinterprets every shift of one business: the Tallinn wall-clock time
 * it was stored as becomes the same wall-clock time in the business's real
 * zone, and `business.time_zone` is set to that zone in the same transaction.
 *
 * What it does not touch, deliberately:
 * - attendance time entries: real clock events, already the right instants;
 * - availability templates and staffing targets: stored as local times;
 * - leave and other date-only rows.
 *
 * Guards, so it can only ever run once per business and only on data that is
 * still in the state it assumes:
 * - `--to` is required, must be a known IANA zone and differ from Tallinn;
 * - the business's `time_zone` must still be Europe/Tallinn — after a
 *   successful run it is not, so a second run refuses;
 * - no period of the business may be generating.
 * Without `--apply` it only reports what it would change.
 *
 * The Google calendars are then resynced through the existing queues: the
 * location calendars' `calendar_sync` rows are marked pending (the sync never
 * re-sends a synced shift it has already sent, because a published shift is
 * otherwise never modified in place) and a sync job is enqueued per published
 * period; the private per-employee calendars are enqueued as a publish would.
 * The .ics feed is rendered from the shifts on every poll and needs nothing.
 *
 *   DATABASE_URL=<owner url> npx tsx scripts/correct-time-zone.ts --business <uuid> --to Europe/Amsterdam
 *   DATABASE_URL=<owner url> npx tsx scripts/correct-time-zone.ts --business <uuid> --to Europe/Amsterdam --apply
 */
import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { pool, withTenantContext } from '../db/client';
import { isTimeZone } from '../lib/admin/region';
import { enqueueCalendarSync } from '../modules/scheduling/jobs/scheduling-publish';
import { enqueuePrivateCalendarSyncs } from '../modules/scheduling/server/calendar/private-calendar';

/** The zone every tenant ran on before migration 0054. */
export const FROM_ZONE = 'Europe/Tallinn';

export class CorrectionRefused extends Error {}

export type CorrectionReport = {
  businessId: string;
  from: string;
  to: string;
  applied: boolean;
  shifts: number;
  startedShifts: number;
  calendarRowsResynced: number;
  publishedPeriodsResynced: number;
  at: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function correctTimeZone(businessId: string, to: string, apply: boolean): Promise<CorrectionReport> {
  if (!uuidPattern.test(businessId)) throw new CorrectionRefused('--business must be a business id');
  if (!isTimeZone(to)) throw new CorrectionRefused(`--to ${JSON.stringify(to)} is not an IANA time zone`);
  if (to === FROM_ZONE) throw new CorrectionRefused(`--to must differ from ${FROM_ZONE}`);

  return withTenantContext(businessId, async (tx) => {
    // Locked so two runs, or a run and an admin change of the zone, are ordered.
    const business = await tx.execute(sql`select time_zone from public.business where id = ${businessId} for update`);
    if (business.rows.length === 0) throw new CorrectionRefused('no such business');
    const current = String(business.rows[0].time_zone);
    if (current !== FROM_ZONE) {
      throw new CorrectionRefused(`business.time_zone is ${current}, not ${FROM_ZONE}: already corrected, or never on ${FROM_ZONE}; nothing changed`);
    }
    const known = await tx.execute(sql`select 1 from pg_timezone_names where name = ${to}`);
    if (known.rows.length === 0) throw new CorrectionRefused(`the database does not know ${to}`);
    const running = await tx.execute(sql`
      select 1 from scheduling.schedule_period where business_id = ${businessId} and status = 'generating' limit 1`);
    if (running.rows.length > 0) throw new CorrectionRefused('a schedule is being generated; run again when it has finished');

    const counts = await tx.execute(sql`
      select count(*)::int as shifts, count(*) filter (where lower(time_range) <= now())::int as started
      from scheduling.shift where business_id = ${businessId}`);
    const report: CorrectionReport = {
      businessId, from: FROM_ZONE, to, applied: false,
      shifts: Number(counts.rows[0].shifts), startedShifts: Number(counts.rows[0].started),
      calendarRowsResynced: 0, publishedPeriodsResynced: 0, at: new Date().toISOString(),
    };
    if (!apply) return report;

    // Same wall clock, new zone. Bounds are kept as stored. The assignment
    // copy of `time_range` follows through its resync trigger (migration 0010),
    // and its exclusion constraint still refuses any overlap this could create.
    await tx.execute(sql`
      update scheduling.shift set time_range = tstzrange(
        (lower(time_range) at time zone ${FROM_ZONE}) at time zone ${to},
        (upper(time_range) at time zone ${FROM_ZONE}) at time zone ${to},
        (case when lower_inc(time_range) then '[' else '(' end) || (case when upper_inc(time_range) then ']' else ')' end))
      where business_id = ${businessId}`);
    await tx.execute(sql`update public.business set time_zone = ${to}, updated_at = now() where id = ${businessId}`);

    const pending = await tx.execute(sql`
      update scheduling.calendar_sync set sync_status = 'pending'
      where business_id = ${businessId} and sync_status = 'synced' returning id`);
    const published = await tx.execute(sql`
      select id from scheduling.schedule_period where business_id = ${businessId} and status = 'published' order by start_date`);
    for (const row of published.rows) await enqueueCalendarSync(tx, { businessId, periodId: String(row.id) });
    await enqueuePrivateCalendarSyncs(tx, businessId);

    return { ...report, applied: true, calendarRowsResynced: pending.rows.length, publishedPeriodsResynced: published.rows.length };
  });
}

async function main() {
  const { values } = parseArgs({ options: { business: { type: 'string' }, to: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  try {
    const report = await correctTimeZone(values.business ?? '', values.to ?? '', values.apply ?? false);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.applied) process.stdout.write('Dry run: nothing changed. Add --apply to correct.\n');
  } catch (error) {
    process.stderr.write(`${error instanceof CorrectionRefused ? 'Refused' : 'Failed'}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith('correct-time-zone.ts')) void main();
