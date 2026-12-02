import { z } from 'zod';

export const notificationCategories = ['published', 'changes', 'cancellations', 'swaps', 'leave', 'open_shifts', 'reminders', 'messages', 'clock_reminders', 'attendance_alerts', 'tasks'] as const;
/** How long before a shift a reminder may go out, in minutes. */
export const reminderLeads = [60, 120, 720, 1440] as const;
export type ReminderLead = typeof reminderLeads[number];
export type NotificationCategory = typeof notificationCategories[number];
const channels = z.array(z.enum(['email', 'telegram', 'push'])).max(3).refine((values) => new Set(values).size === values.length);
export const notificationPreferencesSchema = z.object({
  published: channels, changes: channels, cancellations: channels,
  swaps: channels, leave: channels, open_shifts: channels,
  // Added after the matrix was first saved: a stored choice without it still parses.
  reminders: channels.default([]),
  // Added for manager messages; `preferencesFor` seeds it from `published`.
  messages: channels.default([]),
  // Added for clock reminders; `preferencesFor` seeds it from `published` too.
  clock_reminders: channels.default([]),
  // Added for manager attendance alerts; seeded from `published` the same way.
  attendance_alerts: channels.default([]),
  // Added for Tasks; `preferencesFor` seeds it from `changes`, a task being a change to someone's work.
  tasks: channels.default([]),
}).strict();
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export function preferencesFor(value: unknown, legacyChannel: string): NotificationPreferences {
  const parsed = notificationPreferencesSchema.safeParse(value);
  if (parsed.success) {
    // A matrix saved before the row existed: a message, a clock reminder or an attendance alert reaches people the way a published schedule does,
    // and a task notification the way a schedule change does, so nobody silently loses either.
    const stored = value as Record<string, unknown>;
    const missing = (['messages', 'clock_reminders', 'attendance_alerts'] as const).filter((row) => !(row in stored));
    return {
      ...parsed.data,
      ...Object.fromEntries(missing.map((row) => [row, [...parsed.data.published]])),
      ...('tasks' in stored ? {} : { tasks: [...parsed.data.changes] }),
    };
  }
  const fallback = legacyChannel === 'email' || legacyChannel === 'telegram' ? [legacyChannel] : [];
  return Object.fromEntries(notificationCategories.map((category) => [category, [...fallback]])) as NotificationPreferences;
}
export function categoryFor(event: string): NotificationCategory {
  if (event === 'schedule_published') return 'published';
  if (event === 'schedule_changed') return 'changes';
  if (event === 'schedule_cancelled') return 'cancellations';
  if (event === 'swap_open_posted') return 'open_shifts';
  if (event === 'shift_reminder') return 'reminders';
  if (event === 'manager_message') return 'messages';
  if (event === 'clock_in_reminder' || event === 'clock_out_reminder') return 'clock_reminders';
  if (event.startsWith('attendance_')) return 'attendance_alerts';
  if (event.startsWith('task_')) return 'tasks';
  // A channel test names its channel outright; the row it lands in is never consulted.
  if (event === 'channel_test') return 'published';
  if (event.startsWith('leave_')) return 'leave';
  return 'swaps';
}

export const welcomeChannels = ['push', 'telegram', 'email'] as const;
export type WelcomeChannel = typeof welcomeChannels[number];

/**
 * The welcome screen's one choice as a whole matrix: the channel in
 * every category, or, for "Later", what the person already effectively had —
 * empty for a new account, the legacy single channel for an old one — so the
 * stored matrix never takes a delivery away. Every row is written from
 * `notificationCategories`, so a category added later is covered too.
 */
export function welcomePreferences(channel: WelcomeChannel | null, legacyChannel: string): NotificationPreferences {
  if (channel === null) return preferencesFor(null, legacyChannel);
  return Object.fromEntries(notificationCategories.map((category) => [category, [channel]])) as NotificationPreferences;
}
