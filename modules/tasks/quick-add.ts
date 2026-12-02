import { DAY_MS } from '@/lib/dates';

/**
 * The Ask dock's quick-add line (spec §3d.7): one typed line
 * becomes a task title and the tokens the dock shows as chips before Enter.
 * Pure — the caller passes today and now in the business's zone, the eligible
 * people and the project's sections — so a line always parses the same way.
 *
 * - A token is a whole whitespace-separated word (two for `next fri`), so
 *   `email@host`, `a#b` and `tomorrow,` are text. `\@` and `\#` are a literal
 *   `@` and `#` in the title.
 * - A later token of a kind replaces an earlier one, whose words return to the
 *   title. What is left, whitespace-collapsed and trimmed, is the title; it may
 *   be empty, and the dock decides what that means.
 * - `@name` starts with a letter; `_` or `-` stands for a space, so a full name
 *   is `@Mari_Tamm` and `@Mari_T` narrows two Maris. Case- and accent-blind
 *   prefix match on the first name or the full name; an exact match beats
 *   longer ones (`@Mari` is Mari, not Marina). Several or no matches is a
 *   problem, on which the dock blocks Enter.
 * - `#section` starts with a letter (`` is text), `_` or `-` for a space, the
 *   same matching. Several matches is a problem, as for a person; no match
 *   proposes a new section with the typed name.
 * - Dates, EN and ET in either locale: today/täna, tomorrow/homme,
 *   yesterday/eile; a weekday (`fri`, `friday`, `reede`, `reedel`, `ree`) is its
 *   next occurrence including today; `next fri`, `järgmine reede` or
 *   `järgmisel reedel` is that day in the following Monday–Sunday week; `+3d`,
 *   `+2w`; `28.10`, `28.10.`, `28/10`, `28.10.2027` (`1.5` is a quantity).
 *   Without a year it is this year, or next year when this year's date is more
 *   than 30 days past. A date that does not exist (`31.02`) is text.
 * - Times: `7:30`, `19:00`, `7pm`, `7.30pm` anywhere; the dotted `7.30` only
 *   right after `at`, `kl` or `kell`, so `2.50` is a quantity and `12.10` a
 *   date. A marker right before a time joins its token. A bare number is text.
 *   A time without a date is due today, or tomorrow once `now` is past it; with
 *   a `now` that is not a zero-padded `HH:mm`, time words stay text.
 * - `locale` is accepted from the caller, but no word reads differently by it.
 */

export type QuickAddPerson = { id: string; firstName: string; lastName: string };
export type QuickAddSection = { id: string; name: string };
export type QuickAddInput = {
  text: string;
  /** `YYYY-MM-DD`, tenant-local. */
  today: string;
  /** `HH:mm`, zero-padded, tenant-local. */
  now: string;
  people: QuickAddPerson[];
  sections: QuickAddSection[];
  locale: 'en' | 'et';
};
export type QuickAddToken =
  | { kind: 'person'; personId: string; start: number; end: number }
  /** `name` is the matched section's name, or the typed one when `sectionId` is null (the dock offers to create it). */
  | { kind: 'section'; sectionId: string | null; name: string; start: number; end: number }
  | { kind: 'date'; dueOn: string; start: number; end: number }
  | { kind: 'time'; dueTime: string; start: number; end: number };
export type QuickAddProblem =
  | { kind: 'unknown_person'; text: string; start: number; end: number }
  | { kind: 'ambiguous_person'; text: string; candidates: string[]; start: number; end: number }
  | { kind: 'ambiguous_section'; text: string; candidates: string[]; start: number; end: number };
export type QuickAddResult = {
  title: string;
  assigneeId: string | null;
  sectionId: string | null;
  newSectionName: string | null;
  dueOn: string | null;
  dueTime: string | null;
  /** In text order; `start`/`end` are offsets into `text`, end exclusive. */
  tokens: QuickAddToken[];
  problems: QuickAddProblem[];
};

/**
 * Case- and accent-blind. `\p{M}` drops only the marks NFD splits off;
 * `\p{Diacritic}` would also drop `^` and read `fri^` as Friday.
 */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** A name folded with `_`/`-` as a space, so `@mari_liis` finds Mari-Liis. */
const key = (text: string) => fold(text).replace(/[\s_-]+/g, ' ').trim();

// Maps, not object literals: a typed `constructor` must not find a prototype key.
const RELATIVE = new Map([['today', 0], ['tana', 0], ['tomorrow', 1], ['homme', 1], ['yesterday', -1], ['eile', -1]]);
// ET single letters (E, T, K…) are left out on purpose: too easily a word.
const WEEKDAYS = new Map(
  [
    ['monday mon esmaspaev esmaspaeval esm', 1],
    ['tuesday tue teisipaev teisipaeval tei', 2],
    ['wednesday wed kolmapaev kolmapaeval kol', 3],
    ['thursday thu neljapaev neljapaeval nel', 4],
    ['friday fri reede reedel ree', 5],
    ['saturday sat laupaev laupaeval lau', 6],
    ['sunday sun puhapaev puhapaeval puh', 7],
  ].flatMap(([names, day]) => (names as string).split(' ').map((name) => [name, day as number] as const)),
);
const NEXT = new Set(['next', 'jargmine', 'jargmisel']);
// A dotted time needs one of these right before it; a quantity like `2.50` has none.
const TIME_MARKERS = new Set(['at', 'kl', 'kell']);

const NAME = /^[@#](\p{L}[\p{L}\p{M}\p{N}_'-]*)$/u;
const TWELVE_HOUR = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)$/;
const CLOCK = /^(\d{1,2})([:.])(\d{2})$/;
const NOW = /^([01]\d|2[0-3]):[0-5]\d$/;
// `1.5` is a quantity, not 1 May: a one-digit month after a dot needs a trailing dot or a year.
const DAY_MONTH = /^(?!\d{1,2}\.\d$)(\d{1,2})([./])(\d{1,2})(?:\2(\d{4})?)?$/;
const OFFSET = /^\+(\d{1,3})([dw])$/;

/** Days since 1970-01-01 for a date that exists, else null. UTC, so no host zone shifts it. */
function dayNumber(year: number, month: number, day: number): number | null {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const exists = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return exists ? date.getTime() / DAY_MS : null;
}

const isoDate = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** ISO weekday, Monday = 1 … Sunday = 7. */
const weekday = (day: number) => new Date(day * DAY_MS).getUTCDay() || 7;
const pad = (n: number) => String(n).padStart(2, '0');

function dayMonth(day: number, month: number, year: string | undefined, today: number): number | null {
  if (year !== undefined) return dayNumber(Number(year), month, day);
  const current = Number(isoDate(today).slice(0, 4));
  // Compared as strings so 29.02 can be placed before knowing whether its year has one.
  const past = `${current}-${pad(month)}-${pad(day)}` < isoDate(today - 30);
  return dayNumber(past ? current + 1 : current, month, day);
}

/** One word (already `fold`ed) as a date or a time, or null when it is title text. */
function readWord(word: string, today: number, marked: boolean): { dueOn: string } | { dueTime: string } | null {
  const relative = RELATIVE.get(word);
  if (relative !== undefined) return { dueOn: isoDate(today + relative) };
  const named = WEEKDAYS.get(word);
  if (named !== undefined) return { dueOn: isoDate(today + ((named - weekday(today) + 7) % 7)) };
  const offset = OFFSET.exec(word);
  if (offset) return { dueOn: isoDate(today + Number(offset[1]) * (offset[2] === 'w' ? 7 : 1)) };

  const twelve = TWELVE_HOUR.exec(word);
  if (twelve) {
    const hour = Number(twelve[1]);
    const minute = Number(twelve[2] ?? 0);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    return { dueTime: `${pad((hour % 12) + (twelve[3] === 'pm' ? 12 : 0))}:${pad(minute)}` };
  }

  const clock = CLOCK.exec(word);
  // After a marker `12.10` is a time; elsewhere a dotted pair is a date or text.
  if (clock && (clock[2] === ':' || marked) && Number(clock[1]) < 24 && Number(clock[3]) < 60) {
    return { dueTime: `${pad(Number(clock[1]))}:${clock[3]}` };
  }
  const parts = DAY_MONTH.exec(word);
  const day = parts ? dayMonth(Number(parts[1]), Number(parts[3]), parts[4], today) : null;
  return day === null ? null : { dueOn: isoDate(day) };
}

/**
 * Items any of whose keys starts with the query; an exact key beats longer ones.
 * One pass over every key, so `@Mari_L` is ambiguous between Mari-Liis (first
 * name) and Mari Lepik (full name) instead of silently the first.
 */
function match<T>(items: T[], query: string, keysOf: (item: T) => string[]): T[] {
  const prefixed = items.filter((item) => keysOf(item).some((k) => k.startsWith(query)));
  const exact = prefixed.filter((item) => keysOf(item).includes(query));
  return exact.length > 0 ? exact : prefixed;
}

type Span = { start: number; end: number };

export function parseQuickAdd({ text, today, now, people, sections }: QuickAddInput): QuickAddResult {
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  // Without a usable today no date can be placed, so date and time words stay text.
  const base = ymd ? dayNumber(Number(ymd[1]), Number(ymd[2]), Number(ymd[3])) : null;
  const words = Array.from(text.matchAll(/\S+/g), (m) => ({ word: m[0], start: m.index, end: m.index + m[0].length }));

  let mention: (Span & { name: string }) | null = null;
  let tag: (Span & { name: string }) | null = null;
  let date: (Span & { dueOn: string }) | null = null;
  let time: (Span & { dueTime: string }) | null = null;

  for (let i = 0; i < words.length; i++) {
    const { word, start, end } = words[i];
    const name = NAME.exec(word);
    if (name) {
      if (word[0] === '@') mention = { name: name[1], start, end };
      else tag = { name: name[1], start, end };
      continue;
    }
    if (base === null) continue;
    const lowered = fold(word);
    const following = words[i + 1];
    const nextDay = following && NEXT.has(lowered) ? WEEKDAYS.get(fold(following.word)) : undefined;
    if (nextDay !== undefined) {
      const monday = base - (weekday(base) - 1);
      date = { dueOn: isoDate(monday + 7 + nextDay - 1), start, end: following.end };
      i++;
      continue;
    }
    const marker = i > 0 && TIME_MARKERS.has(fold(words[i - 1].word)) ? words[i - 1] : null;
    const read = readWord(lowered, base, marker !== null);
    if (read && 'dueOn' in read) date = { ...read, start, end };
    // Placing a time needs `now`, so without a usable one it stays text.
    else if (read && NOW.test(now)) time = { ...read, start: marker?.start ?? start, end };
  }

  const tokens: QuickAddToken[] = [];
  const problems: QuickAddProblem[] = [];
  let assigneeId: string | null = null;
  if (mention) {
    const { name, start, end } = mention;
    const found = match(people, key(name), (p) => [key(p.firstName), key(`${p.firstName} ${p.lastName}`)]);
    if (found.length === 1) {
      assigneeId = found[0].id;
      tokens.push({ kind: 'person', personId: assigneeId, start, end });
    } else if (found.length === 0) {
      problems.push({ kind: 'unknown_person', text: name, start, end });
    } else {
      problems.push({ kind: 'ambiguous_person', text: name, candidates: found.map((p) => p.id), start, end });
    }
  }

  let sectionId: string | null = null;
  let newSectionName: string | null = null;
  if (tag) {
    const { name, start, end } = tag;
    const found = match(sections, key(name), (s) => [key(s.name)]);
    if (found.length > 1) {
      problems.push({ kind: 'ambiguous_section', text: name, candidates: found.map((s) => s.id), start, end });
    } else {
      if (found.length === 1) sectionId = found[0].id;
      else newSectionName = name.replace(/[_-]+/g, ' ').trim();
      tokens.push({ kind: 'section', sectionId, name: newSectionName ?? found[0].name, start, end });
    }
  }

  if (date) tokens.push({ kind: 'date', ...date });
  if (time) tokens.push({ kind: 'time', ...time });
  const dueOn = date?.dueOn ?? (time && base !== null ? isoDate(time.dueTime < now ? base + 1 : base) : null);

  tokens.sort((a, b) => a.start - b.start);
  let title = '';
  let from = 0;
  for (const span of [...tokens, ...problems].sort((a, b) => a.start - b.start)) {
    title += text.slice(from, span.start);
    from = span.end;
  }
  title = (title + text.slice(from)).replace(/\\([@#])/g, '$1').replace(/\s+/g, ' ').trim();

  return { title, assigneeId, sectionId, newSectionName, dueOn, dueTime: time?.dueTime ?? null, tokens, problems };
}
