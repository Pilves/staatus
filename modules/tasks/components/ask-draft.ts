import { postTurn, postWithRetry } from '@/components/assistant/panel';
import { redactUuids } from '@/lib/assistant/redact';
import type { QuickAddPerson } from '../quick-add';
import type { Span } from './dock-line';

// The dock's Ask (§3d.7): Ctrl/⌘+Enter sends the line to Ask
// Staatus as one turn, under the person's own session, and its `tasks.createMany`
// (or `tasks.create`) proposal comes back as Draft rows. The proposal itself is
// never confirmed: the Draft card's Add writes the rows through `createTasks`,
// so nothing is written until the person adds them.

export type ProposedTask = { title: string; assigneeEmployeeId?: string | null; dueOn?: string | null; dueTime?: string | null };
export type DraftLine = { text: string; dismissed: Span[] };
export type AskAnswer = { sectionId: string; tasks: ProposedTask[] } | { text: string } | { error: 'busy' | 'failed' };

/** One turn for the line, naming the open project and section so the draft lands there without a lookup. */
export async function askForDraft(line: string, place: { project: string; section: string; sectionId: string }, locale: string): Promise<AskAnswer> {
  const content = `${line}\n\n(Open in the task dock: project ${JSON.stringify(place.project)}, section ${JSON.stringify(place.section)} (id ${place.sectionId}).)`;
  const result = await postWithRetry(() => postTurn([{ role: 'user', content }], locale, () => {}), () => {});
  if ('error' in result) return { error: result.error === 'failed' ? 'failed' : 'busy' };
  const { proposal } = result;
  if (proposal?.operation === 'tasks.createMany' && Array.isArray(proposal.input.tasks)) {
    return { sectionId: String(proposal.input.sectionId), tasks: proposal.input.tasks as ProposedTask[] };
  }
  if (proposal?.operation === 'tasks.create') {
    const { sectionId, ...task } = proposal.input;
    return { sectionId: String(sectionId), tasks: [task as ProposedTask] };
  }
  // A question back, or a proposal that is not a task draft: the reply is all there is to show.
  return { text: redactUuids(result.text, '…').trim() };
}

/**
 * A proposed task as a line the quick-add parser reads back into the same task: the
 * title first, masked as a dismissed span so a word like "friday" in it stays
 * title text, then `@First_Last`, `d.m.yyyy` and `HH:mm`. An assignee the dock
 * does not list (not eligible here) is left off; `dropped` says so.
 */
export function draftLine(task: ProposedTask, people: QuickAddPerson[]): DraftLine & { dropped: boolean } {
  const title = task.title.replace(/\s+/g, ' ').trim();
  const person = people.find((p) => p.id === task.assigneeEmployeeId);
  const [year, month, day] = task.dueOn?.split('-').map(Number) ?? [];
  const tokens = [
    ...(person ? [`@${`${person.firstName} ${person.lastName}`.trim().replace(/\s+/g, '_')}`] : []),
    ...(task.dueOn ? [`${day}.${month}.${year}`] : []),
    ...(task.dueOn && task.dueTime ? [task.dueTime] : []),
  ];
  return {
    text: [title, ...tokens].join(' '),
    dismissed: title ? [{ start: 0, end: title.length }] : [],
    dropped: Boolean(task.assigneeEmployeeId) && !person,
  };
}
