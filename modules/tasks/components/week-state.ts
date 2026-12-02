import { addDays } from '@/lib/dates';
import type { TaskView } from '../server/views';
import { tasksIn, type Section } from './board-state';

// The Week plan's dates (§3d.7). Every date is a business-local
// calendar day (`YYYY-MM-DD`, ADR 0033), so the arithmetic runs in UTC on the
// bare date and never meets a zone or a daylight-saving change.

/** A real calendar day written as `YYYY-MM-DD`, or false. */
export function isDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
}

export { addDays };

/** The lanes of the week around `day`: the No date lane (null), then Monday to Sunday. */
export function weekLanes(day: string): (string | null)[] {
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  return [null, ...Array.from({ length: 7 }, (_, offset) => addDays(monday, offset))];
}

/** A task sits in its due date's lane, an undated one in No date. */
export const inLane = (task: TaskView, lane: string | null) => (task.dueOn ?? null) === lane;

/** The week's reading order: lane by lane, then section by section, then position. */
export function weekOrder(tasks: TaskView[], sections: Section[], lanes: (string | null)[]): TaskView[] {
  return lanes.flatMap((lane) => sections.flatMap((section) => tasksIn(tasks, section.id).filter((task) => inLane(task, lane))));
}
