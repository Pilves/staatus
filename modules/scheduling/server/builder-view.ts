import type { GridDay, GridShift } from './grid';
import type { SchedulePerson } from './schedule-view';
import { addDays, schedulePeople } from './schedule-view';
import { availabilityWindows, type TemplateRow, type ExceptionRow } from '../rules/availability';
import { covers, intersect, merge, type Interval } from '../rules/interval';
import { fromLocal, localParts } from '../rules/zoned';

export type BuilderPerson = SchedulePerson & { roleIds?: string[]; mainRoleId?: string | null };
export type BuilderAvailability = {
  employeeId: string;
  templates: TemplateRow[];
  /** `cannot`: the employee's own "can't work" weekday (ADR 0053), which only they change. */
  exceptions: (ExceptionRow & { approvedLeave: boolean; cannot?: boolean; setByEmployee?: boolean })[];
  pending: { from: string; to: string; startTime: string | null; endTime: string | null }[];
};
export type BuilderDayContext = { state: 'leave' | 'unavailable' | 'partial' | 'preference' | 'available' | null; windows: string; pending: boolean };

/** Context, not an eligibility answer. The write/precheck remains authoritative. */
export function builderDayContext(data: BuilderAvailability | undefined, date: string, zone: string, needed?: Interval[]): BuilderDayContext {
  const result: BuilderDayContext = { state: null, windows: '', pending: false };
  if (!data) return result;
  result.pending = data.pending.some(p => p.from <= date && p.to >= date);
  const interval = { start: fromLocal(date, 0, zone), end: fromLocal(addDays(date, 1), 0, zone) };
  const windows = merge([addDays(date, -1), date].flatMap(d => availabilityWindows(d, data.templates, data.exceptions, 'hard', zone)))
    .map(w => intersect(w, interval)).filter((w): w is Interval => w !== null);
  const explicit = data.exceptions.filter(e => e.date === date);
  const hasHard = data.templates.some(t => t.kind === 'hard') || data.exceptions.some(e => e.kind === 'hard' && (e.date === date || e.date === addDays(date, -1)));
  if (hasHard && !windows.length) result.state = explicit.some(e => e.approvedLeave) ? 'leave' : 'unavailable';
  else if (hasHard && !covers(windows, interval)) {
    // A normal weekly window is quiet when it covers every relevant shift.
    // Date-specific limits still explain why a person cannot work all day.
    if (needed === undefined || needed.some(slot => !covers(windows, slot)) || explicit.some(e => e.kind === 'hard' && e.startMinutes !== null)) result.state = 'partial';
    const time = (d: Date) => { const p = localParts(d, zone); return `${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`; };
    result.windows = windows.map(w => `${time(w.start)}–${+w.end === +interval.end ? '24:00' : time(w.end)}`).join(', ');
  } else if (explicit.some(e => e.kind === 'soft' && !e.isAvailable)) result.state = 'preference';
  else if (!result.pending && explicit.some(e => e.setByEmployee && e.isAvailable && e.kind === 'hard'
    && e.startMinutes === null && e.endMinutes === null)) result.state = 'available';
  return result;
}

/** Preserve retained assignments and full-period hours even when roles/dates are filtered. */
export function builderGroups(people: BuilderPerson[], shifts: GridShift[], knownRoles: { id: string; name: string }[], filter: string, locale: string) {
  const used = new Set([...people.flatMap(p => p.roleIds ?? []), ...shifts.map(s => s.roleId)]);
  const names = new Map(knownRoles.filter(r => used.has(r.id)).map(r => [r.id, r.name]));
  shifts.forEach(s => names.set(s.roleId, s.roleName));
  const roles = [...names].map(([id, name]) => ({ id, name })).sort((a,b) => {
    const ai = knownRoles.findIndex(r => r.id === a.id), bi = knownRoles.findIndex(r => r.id === b.id);
    return (ai < 0 ? Infinity : ai) - (bi < 0 ? Infinity : bi) || a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id);
  });
  const roster = schedulePeople(people, shifts, locale).map(p => {
    const roleIds = new Set([...(people.find(x => x.id === p.id)?.roleIds ?? []), ...shifts.filter(s => s.employeeId === p.id).map(s => s.roleId)]);
    const ordered = roles.filter(r => roleIds.has(r.id)).map(r => r.id);
    const person = people.find(x => x.id === p.id);
    const held = person?.roleIds ?? [];
    const main = person?.mainRoleId;
    return { ...p, roleIds: ordered, mainRoleId: main && held.includes(main) ? main : ordered.find(id => held.includes(id)) ?? ordered[0] };
  });
  const groups = roles.filter(r => filter === 'all' || r.id === filter).map(role => ({
    ...role, people: roster.filter(p => filter === 'all' ? p.mainRoleId === role.id : p.roleIds.includes(role.id)),
  }));
  if (filter === 'all' && roster.some(p => p.roleIds.length === 0)) groups.push({ id: 'unassigned-role', name: '', people: roster.filter(p => !p.roleIds.length) });
  return { roles, groups };
}

export function builderDates(days: GridDay[], month: string) {
  return days.filter(d => d.date.slice(0, 7) === month);
}
