/**
 * Turns a person's stated notification preference into the channel a delivery
 * job should actually use (the project documentation §3.7).
 *
 * Pure and dependency-free on purpose: the settings summary (`settings.ts`) and
 * the publish review's check for people who will not be told (`review.ts`) both
 * use this instead of re-deciding, so "which channel?" has one answer for them.
 *
 * Only Telegram is decided here. Every other preference resolves to the in-app
 * bell, which every user always has. `whatsapp` and `google_calendar` are
 * selectable before their delivery exists. `email` and web push are delivered
 * from the per-category matrix in `enqueueNotification` (`enqueue.ts`), not by
 * this function. A fallback is never a drop: the caller still writes a
 * `notification_log` row.
 */
import type { notificationChannelPreference } from '../../db/schema';

export type ChannelPreference = (typeof notificationChannelPreference.enumValues)[number];

export type ChannelDecision =
  /** Send over Telegram to this chat. */
  | { kind: 'telegram'; chatId: number }
  /** In-app bell only. */
  | { kind: 'in_app' }
  /** Telegram chosen but no chat linked — log `pending_link`, never drop. */
  | { kind: 'pending_link' };

export function resolveChannel(account: {
  notificationChannel: ChannelPreference;
  telegramChatId: number | null;
}): ChannelDecision {
  if (account.notificationChannel !== 'telegram') return { kind: 'in_app' };
  return account.telegramChatId === null
    ? { kind: 'pending_link' }
    : { kind: 'telegram', chatId: account.telegramChatId };
}
