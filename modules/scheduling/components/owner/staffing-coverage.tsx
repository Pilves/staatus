import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { UsersThree } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { formatDateRange } from '@/lib/i18n/dates';
import type { Target } from './staffing-form';
import styles from './staffing-coverage.module.css';

const weekdays = [1, 2, 3, 4, 5, 6, 7];
// 1 January 2024 was a Monday; weekday names come from Intl in the reader's locale.
const dayOf = (weekday: number) => new Date(Date.UTC(2024, 0, weekday));

type StaffingRow = { id: string; roleId: string; startTime: string; endTime: string; days: Map<number, Target> };

/**
 * The standing targets as rows of one role and time window. A row's id is its
 * earliest weekday's target id, so the page can open the same row's panel.
 */
export function staffingRows(targets: Target[]): StaffingRow[] {
  const rows = new Map<string, StaffingRow>();
  for (const target of [...targets].sort((a, b) => a.weekday - b.weekday)) {
    if (target.effectiveFrom !== null) continue;
    const key = `${target.roleId} ${target.startTime} ${target.endTime}`;
    const row = rows.get(key) ?? { id: target.id, roleId: target.roleId, startTime: target.startTime, endTime: target.endTime, days: new Map() };
    row.days.set(target.weekday, target);
    rows.set(key, row);
  }
  return [...rows.values()];
}

/**
 * The week at a glance: one row per role and time window,
 * one column per weekday, the headcount in each cell. A cell opens its target
 * in the side panel (`?edit=<id>`); an empty cell opens its row with that day selected.
 * The row header opens the whole row (`?window=<id of its first day>`).
 *
 * The generator creates shifts only where a standing target exists, so the
 * weekdays with none are counted above the table. Seasonal overrides only
 * apply inside their dates and sit behind a disclosure below it.
 */
export async function StaffingWeek({ targets, roles, editableRoleIds = roles.map(role => role.id) }: { targets: Target[]; roles: { id: string; name: string }[]; editableRoleIds?: string[] }) {
  const t = await getTranslations('OwnerStaffing');
  const locale = await getLocale();
  const narrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const roleName = (roleId: string) => roles.find((role) => role.id === roleId)?.name ?? t('unknownRoleName');
  const roleRank = (roleId: string) => { const rank = roles.findIndex(role => role.id === roleId); return rank < 0 ? Infinity : rank; };

  const standing = targets.filter((target) => target.effectiveFrom === null);
  const seasonal = targets.filter((target) => target.effectiveFrom !== null);
  const ordered = staffingRows(standing).sort((a, b) =>
    roleRank(a.roleId) - roleRank(b.roleId) || roleName(a.roleId).localeCompare(roleName(b.roleId), locale) || a.startTime.localeCompare(b.startTime));
  // By role, then weekday, date and time, so one weekday's seasons read in calendar order.
  seasonal.sort((a, b) => roleRank(a.roleId) - roleRank(b.roleId) || roleName(a.roleId).localeCompare(roleName(b.roleId), locale) || a.weekday - b.weekday
    || a.effectiveFrom!.localeCompare(b.effectiveFrom!) || a.startTime.localeCompare(b.startTime));
  const cellLink = `${styles.action} flex min-h-11 touch-manipulation items-center justify-center rounded-md font-mono tabular-nums underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`;

  return (
    <>
      {ordered.length === 0
        ? <p className="mt-8 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p>
        : (
          <div className="mt-8">
            <div className={styles.weekScroll} role="region" aria-label={t('tableCaption')} tabIndex={0}>
          <table className="w-full table-fixed border-collapse text-sm">
            <caption className="sr-only">{t('tableCaption')}</caption>
            <thead>
              <tr className="border-b border-zinc-300 dark:border-zinc-700">
                <th scope="col" className={`${styles.rowHeader} bg-zinc-50 dark:bg-zinc-950 w-28 py-2 text-left font-medium sm:w-44`}><span className="sr-only">{t('rowHeader')}</span></th>
                {weekdays.map((day) => (
                  <th key={day} scope="col" className="py-2 text-center font-medium">
                    {/* Single letters on a phone (ET: E T K N R L P), short names from 640 px. */}
                    <abbr title={t(`weekday${day}`)} className="no-underline">
                      <span className="sm:hidden">{narrow.format(dayOf(day))}</span>
                      <span className="hidden sm:inline">{short.format(dayOf(day))}</span>
                    </abbr>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ordered.map((row) => {
                const name = roleName(row.roleId);
                return (
                  <tr key={`${row.roleId} ${row.startTime} ${row.endTime}`} className="border-b border-zinc-200 dark:border-zinc-800">
                    <th scope="row" className={`${styles.rowHeader} bg-zinc-50 dark:bg-zinc-950 py-1 pr-2 text-left font-normal`}>
                      <Link
                        href={`?window=${row.id}`}
                        scroll={false}
                        aria-label={t('rowLabel', { role: name, start: row.startTime, end: row.endTime })}
                        className={`${styles.action} flex min-h-11 touch-manipulation flex-col justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
                      >
                        <span className="block font-medium underline decoration-accent underline-offset-4 [overflow-wrap:anywhere]">{name}</span>
                        <span className="block font-mono text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{row.startTime}–{row.endTime}</span>
                      </Link>
                    </th>
                    {weekdays.map((day) => {
                      const target = row.days.get(day);
                      return (
                        <td key={day} className="text-center">
                          {target
                            ? (
                              <Link
                                href={`?edit=${target.id}`}
                                scroll={false}
                                aria-label={t('cellLabel', { role: name, day: t(`weekday${day}`), start: row.startTime, end: row.endTime, count: target.headcount })}
                                title={t('cellLabel', { role: name, day: t(`weekday${day}`), start: row.startTime, end: row.endTime, count: target.headcount })}
                                className={cellLink}
                              >
                                {target.headcount}
                              </Link>
                            )
                            : editableRoleIds.includes(row.roleId) ? (
                              <Link href={`?window=${encodeURIComponent(row.id)}&addDay=${day}`} scroll={false}
                                aria-label={t('addCellLabel', { role: name, day: t(`weekday${day}`), start: row.startTime, end: row.endTime })} title={t('addCellLabel', { role: name, day: t(`weekday${day}`), start: row.startTime, end: row.endTime })} className={cellLink}>
                                +
                              </Link>
                            ) : <span className="text-zinc-400 dark:text-zinc-600" aria-label={t('cellNone')}>–</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
            </div>
          </div>
        )}

      {seasonal.length > 0 && (
        <details className={`${styles.details} mt-8`}>
          <summary className="inline-flex min-h-11 cursor-pointer touch-manipulation items-center gap-2 rounded-md border border-zinc-500 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <UsersThree size={18} {...icon} />{t('seasonalTitle')}
            <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-xs tabular-nums dark:bg-zinc-800">{seasonal.length}</span>
          </summary>
          <ul className="mt-2 divide-y divide-zinc-200 dark:divide-zinc-800">
            {seasonal.map((target) => (
              <li key={target.id}>
                {/* Two fixed lines, so every row wraps the same way: what, then when it applies. */}
                <Link href={`?edit=${target.id}`} scroll={false} className="flex min-h-11 touch-manipulation flex-col justify-center rounded-md py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium underline decoration-accent underline-offset-4">{roleName(target.roleId)}</span>
                    <span>{t(`weekday${target.weekday}`)} <span className="font-mono tabular-nums">{target.startTime}–{target.endTime}</span></span>
                    <span className="tabular-nums">× {target.headcount}</span>
                  </span>
                  <span className="text-zinc-600 dark:text-zinc-400">{formatDateRange(locale, target.effectiveFrom!, target.effectiveTo!)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
