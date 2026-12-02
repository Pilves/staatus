import type { TeamDayOff, TeamPerson, TeamShift } from './team-calendar';

/** `unavailable[i]`: the person is off all of `dates[i]`, on every row of theirs. */
export type TeamRow = { person: TeamPerson; mine: boolean; cells: TeamShift[][]; unavailable: boolean[] };
export type TeamGroup = { role: string; rows: TeamRow[] };

const dayKey = (timeZone: string) => {
  // en-CA formats as YYYY-MM-DD, so the key sorts and compares as a string.
  const format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
  return (instant: Date | string) => format.format(new Date(instant));
};

/** `YYYY-MM` as a real month, or null: a hand-edited link must not break the page. */
export function parseMonth(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100 ? value : null;
}

/** First day and length of a `YYYY-MM` month. */
export function monthWindow(month: string) {
  const [year, index] = month.split('-').map(Number);
  return { start: `${month}-01`, days: new Date(Date.UTC(year, index, 0)).getUTCDate() };
}

/** One row per person; role filtering changes its shifts, never duplicates the person. */
export function teamCalendarView(
  data: { me: string; timeZone: string; people: TeamPerson[]; shifts: TeamShift[]; daysOff?: TeamDayOff[]; roleOrder?: string[] },
  now: Date,
  days: number,
  locale: string,
  filter: { personal?: boolean; position?: string; month?: string } = {},
) {
  const key = dayKey(data.timeZone);
  const today = key(now);
  const window = filter.month ? monthWindow(filter.month) : { start: today, days };
  // Noon UTC steps whole days without landing on a zone's DST edge.
  const noon = Date.parse(`${window.start}T12:00:00Z`);
  const dates = Array.from({ length: window.days }, (_, index) => new Date(noon + index * 86_400_000).toISOString().slice(0, 10));
  const column = new Map(dates.map((date, index) => [date, index]));
  const people = new Map(data.people.map((person) => [person.id, person]));

  const daysOff = (data.daysOff ?? []).filter(day => column.has(day.date) && people.has(day.employeeId));
  const shifts = data.shifts.filter(shift => column.has(key(shift.startsAt)) && people.has(shift.employeeId));
  const positions = [...new Set([...shifts.map(shift => shift.roleName), ...daysOff.flatMap(day => day.roles)])].sort((a, b) => {
    const ai = data.roleOrder?.indexOf(a) ?? -1, bi = data.roleOrder?.indexOf(b) ?? -1;
    return (ai < 0 ? Infinity : ai) - (bi < 0 ? Infinity : bi) || a.localeCompare(b, locale);
  });
  const position = filter.position && positions.includes(filter.position) ? filter.position : null;
  const rows = new Map<string, TeamRow>();
  const rowFor = (person: TeamPerson) => {
    const row = rows.get(person.id) ?? { person, mine: person.id === data.me, cells: dates.map(() => []), unavailable: dates.map(() => false) };
    rows.set(person.id, row);
    return row;
  };
  // The viewer remains present even when their chosen window has no shifts.
  const me = people.get(data.me);
  if (me) rowFor(me);
  for (const shift of shifts) {
    if (!position || shift.roleName === position) rowFor(people.get(shift.employeeId)!).cells[column.get(key(shift.startsAt))!].push(shift);
  }
  for (const day of daysOff) {
    if (!position || day.roles.includes(position) || rows.has(day.employeeId)) rowFor(people.get(day.employeeId)!).unavailable[column.get(day.date)!] = true;
  }
  const name = (person: TeamPerson) => `${person.firstName} ${person.lastName}`;
  const visibleRows = [...rows.values()].filter(row => !filter.personal || row.mine)
    .sort((a, b) => Number(b.mine) - Number(a.mine) || name(a.person).localeCompare(name(b.person), locale));
  return {
    dates,
    today: dates.includes(today) ? today : null,
    positions,
    position,
    groups: visibleRows.length ? [{ role: position ?? '', rows: visibleRows }] : [],
    showLocation: new Set(data.shifts.map(shift => shift.locationName)).size > 1,
  };
}

/**
 * Each person's pinned label: their initials, extended only where two or more
 * people in view share them, since the name column scrolls away and "PP" twice
 * tells no one apart. Each person in a clash takes the shortest label none of
 * the others shares at the same lengths, first-name letters before last-name
 * ones by expanding the first or last name. The capitals mark
 * where the last name starts, so labels of different lengths never match.
 * Three characters is the most a 40 px circle holds: people still alike at
 * that length keep their initials, as people with identical names do; the
 * name beside them is all that differs anyway.
 */
export function initialsFor(people: TeamPerson[], locale: string) {
  const chars = (value: string) => [...value.trim()];
  const label = (person: TeamPerson, first: number, last: number) => {
    const [head = '', ...rest] = chars(person.firstName).slice(0, first);
    const [lead = '', ...tail] = chars(person.lastName).slice(0, last);
    return `${head.toLocaleUpperCase(locale)}${rest.join('').toLocaleLowerCase(locale)}${lead.toLocaleUpperCase(locale)}${tail.join('').toLocaleLowerCase(locale)}`;
  };
  const clashes = new Map<string, TeamPerson[]>();
  for (const person of new Map(people.map((entry) => [entry.id, entry])).values()) {
    const key = label(person, 1, 1);
    clashes.set(key, [...(clashes.get(key) ?? []), person]);
  }
  const labels = new Map<string, string>();
  for (const [key, group] of clashes) {
    for (const person of group) {
      const others = group.filter((other) => other !== person);
      const longest = Math.min(3, chars(person.firstName).length + chars(person.lastName).length);
      let found = key;
      search: for (let size = 3; others.length > 0 && size <= longest; size++) {
        for (let first = size - 1; first >= 1; first--) {
          const candidate = label(person, first, size - first);
          if (others.every((other) => label(other, first, size - first) !== candidate)) {
            found = candidate;
            break search;
          }
        }
      }
      labels.set(person.id, found);
    }
  }
  return labels;
}
