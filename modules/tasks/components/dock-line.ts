import { parseQuickAdd, type QuickAddInput, type QuickAddPerson, type QuickAddResult, type QuickAddSection } from '../quick-add';

// The Ask dock's line on top of the quick-add parser: a chip the
// person dismisses returns its words to the title, the dismissal survives
// further typing, and `@`/`#` at the caret open suggestions.

export type Span = { start: number; end: number };

// Private use: never a letter, digit or sign, so the parser reads no token in it.
const MASK = '';

/**
 * Parses the line with the dismissed spans read as title text. Each span is
 * masked with as many private-use characters, so every offset the parser
 * returns still points into the typed text, and the masked words are put back
 * into the title in their order.
 */
export function parseLine(input: QuickAddInput, dismissed: Span[]): QuickAddResult {
  const spans = dismissed.filter((s) => s.end <= input.text.length).sort((a, b) => a.start - b.start);
  if (spans.length === 0) return parseQuickAdd(input);
  let masked = input.text;
  for (const s of spans) masked = masked.slice(0, s.start) + MASK.repeat(s.end - s.start) + masked.slice(s.end);
  const result = parseQuickAdd({ ...input, text: masked });
  const words = spans.map((s) => input.text.slice(s.start, s.end));
  let next = 0;
  return { ...result, title: result.title.replace(/+/g, () => words[next++] ?? '') };
}

/**
 * Carries dismissed spans across one edit of the line: a span wholly before the
 * edit stays, one wholly after it shifts by the change in length, and one the
 * edit touched is dropped (its words are no longer what was dismissed).
 */
export function shiftSpans(spans: Span[], before: string, after: string): Span[] {
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const editEnd = before.length - suffix;
  const delta = after.length - before.length;
  return spans.flatMap((s) => {
    if (s.end <= prefix) return [s];
    if (s.start >= editEnd) return [{ start: s.start + delta, end: s.end + delta }];
    return [];
  });
}

/** What the chip row shows for one parsed line, in text order. */
export type Chip =
  | { kind: 'person'; personId: string; spans: Span[] }
  | { kind: 'section'; sectionId: string; name: string; spans: Span[] }
  | { kind: 'newSection'; name: string; spans: Span[] }
  | { kind: 'when'; dueOn: string; dueTime: string | null; spans: Span[] }
  | { kind: 'unknownPerson'; text: string; spans: Span[] }
  | { kind: 'ambiguousPerson'; text: string; count: number; spans: Span[] }
  | { kind: 'ambiguousSection'; text: string; count: number; spans: Span[] };

/**
 * Tokens become chips. Date and time are one chip (`Tue 28 Oct 07:30`), as a
 * person reads a due moment; a time alone shows the day the parser gave it.
 * Dismissing the chip returns both words.
 */
export function chipsOf(result: QuickAddResult): Chip[] {
  const chips: Chip[] = [];
  const when: Span[] = [];
  for (const token of result.tokens) {
    const spans = [{ start: token.start, end: token.end }];
    if (token.kind === 'person') chips.push({ kind: 'person', personId: token.personId, spans });
    else if (token.kind === 'section') {
      chips.push(token.sectionId === null
        ? { kind: 'newSection', name: token.name, spans }
        : { kind: 'section', sectionId: token.sectionId, name: token.name, spans });
    } else when.push(spans[0]);
  }
  if (when.length > 0 && result.dueOn) chips.push({ kind: 'when', dueOn: result.dueOn, dueTime: result.dueTime, spans: when });
  for (const problem of result.problems) {
    const spans = [{ start: problem.start, end: problem.end }];
    chips.push(problem.kind === 'unknown_person' ? { kind: 'unknownPerson', text: problem.text, spans }
      : problem.kind === 'ambiguous_person' ? { kind: 'ambiguousPerson', text: problem.text, count: problem.candidates.length, spans }
      : { kind: 'ambiguousSection', text: problem.text, count: problem.candidates.length, spans });
  }
  return chips.sort((a, b) => a.spans[0].start - b.spans[0].start);
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Whatever blocks a line from becoming a task, as a sentence; null when it can be added. */
export function blocker(result: QuickAddResult, t: Translate, names: Map<string, string>, only?: { id: string; name: string }): string | null {
  const problem = result.problems[0];
  if (problem?.kind === 'unknown_person') return t('fixUnknownPerson', { name: problem.text });
  if (problem?.kind === 'ambiguous_person') {
    return t('fixAmbiguousPerson', { name: problem.text, people: problem.candidates.map((id) => names.get(id) ?? '').join(', ') });
  }
  // Section names need not be unique, so the sections are counted, not named.
  if (problem?.kind === 'ambiguous_section') return t('fixAmbiguousSection', { name: problem.text, count: problem.candidates.length });
  if (only && (result.newSectionName || (result.sectionId && result.sectionId !== only.id))) return t('draftOneSection', { section: only.name });
  if (result.newSectionName) return t('fixNewSection', { name: result.newSectionName });
  if (!result.title) return t('needTitle');
  return null;
}

/** The `@` or `#` word the caret is in, for the suggestion popover. */
export function mentionAt(text: string, caret: number): (Span & { trigger: '@' | '#'; query: string }) | null {
  let start = caret;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  const trigger = text[start];
  if (trigger !== '@' && trigger !== '#') return null;
  return { trigger, query: text.slice(start + 1, caret), start, end };
}

// As the parser folds: case- and accent-blind, `_`/`-` for a space.
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();

/** People whose first or full name starts with the query, then sections, at most `limit` of each. */
export function suggest(
  trigger: '@' | '#', query: string, people: QuickAddPerson[], sections: QuickAddSection[], limit = 6,
): (QuickAddPerson | QuickAddSection)[] {
  const q = fold(query);
  if (trigger === '@') {
    return people.filter((p) => [p.firstName, `${p.firstName} ${p.lastName}`].some((k) => fold(k).startsWith(q))).slice(0, limit);
  }
  return sections.filter((s) => fold(s.name).startsWith(q)).slice(0, limit);
}

/** The word a suggestion writes: a name's spaces become `_`, which the parser reads as one. */
export const tokenFor = (trigger: '@' | '#', name: string) => `${trigger}${name.trim().replace(/\s+/g, '_')}`;

/** Replaces the mention at `span` with `word` and a space; returns the line and the caret after it. */
export function acceptMention(text: string, span: Span, word: string): { text: string; caret: number } {
  const after = text.slice(span.end).replace(/^\s*/, '');
  const line = `${text.slice(0, span.start)}${word} ${after}`;
  return { text: line, caret: span.start + word.length + 1 };
}

/** Assignees as the parser wants them. The read gives one display name, so the first word is the first name. */
export function quickAddPeople(assignees: { employeeId: string; name: string }[]): QuickAddPerson[] {
  return assignees.map((a) => {
    const [firstName, ...rest] = a.name.trim().split(/\s+/);
    return { id: a.employeeId, firstName: firstName ?? '', lastName: rest.join(' ') };
  });
}

/** Lines of a paste that become Draft rows: trimmed, blank ones and list bullets dropped. */
export function pastedLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
}
