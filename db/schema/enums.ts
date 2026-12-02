import { pgEnum } from 'drizzle-orm/pg-core';

/**
 * Access level a user holds within one business
 * (the project documentation §3.6).
 */
export const accessRole = pgEnum('access_role', [
  'owner',
  'location_manager',
  'employee',
]);

/** Modules a business can enable (the project documentation §1, §2.1). */
export const moduleName = pgEnum('module_name', ['scheduling', 'attendance', 'tasks']);

/**
 * How an employee wants the generator to shape their weeks (ADR 0017). Soft
 * only, and `balanced` is the default and the historical behaviour.
 */
export const schedulingPreference = pgEnum('scheduling_preference', [
  'stable',
  'balanced',
  'varied',
]);

/**
 * How a user wants to be notified (the project documentation §3.7).
 * Distinct from `scheduling.notification_channel`, which records the channel a
 * *delivered* log row actually used: this is the preference, that is the
 * outcome. `whatsapp` and `google_calendar` are selectable before their
 * delivery exists — `resolveChannel` falls back to the in-app bell until then.
 */
export const notificationChannelPreference = pgEnum('notification_channel_preference', [
  'web',
  'telegram',
  'whatsapp',
  'email',
  'google_calendar',
]);
