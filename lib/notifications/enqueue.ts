import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { notificationLog, pushSubscription, user } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { enqueueJob } from '@/lib/jobs/enqueue';
import { leftBy } from '@/lib/people/left';
import { enqueueTelegramDelivery } from '@/lib/jobs/telegram';
import { categoryFor, preferencesFor } from './preferences';
import { APP_PUSH_PREFIX, pushConfig } from './push-config';

/** A device push can reach now: a phone with the app always, a browser only while the platform has its VAPID key pair. */
export async function hasPushDevice(tx: Tx, businessId: string, userId: string): Promise<boolean> {
  const rows = await tx.select({ id: pushSubscription.id }).from(pushSubscription)
    .where(and(
      eq(pushSubscription.businessId, businessId), eq(pushSubscription.userId, userId),
      pushConfig() ? undefined : like(pushSubscription.endpoint, `${APP_PUSH_PREFIX}%`),
    )).limit(1);
  return rows.length > 0;
}

/**
 * One visible history item, with independently tracked deliveries for each
 * selected channel. `channels` replaces the person's matrix for the one call —
 * a channel test goes where it was asked to, selected or not.
 */
export async function enqueueNotification(tx: Tx, input: {
  businessId: string; event: string; payload: Record<string, unknown>; text: string;
  account: { userId: string; notificationChannel: string; notificationPreferences: unknown; telegramChatId: number | null };
  channels?: ('email' | 'telegram' | 'push')[];
}) {
  const { businessId, event, payload, account, text } = input;
  // Someone who has left the business hears nothing more from it (ADR 0061),
  // whichever event names them; the one check every recipient passes.
  const departed = await tx.execute(sql`select 1 from public.employee e
    where e.business_id = ${businessId} and e.user_id = ${account.userId} and ${leftBy('e', sql`now()`)}`);
  if (departed.rows.length > 0) return;
  let selected = input.channels ?? preferencesFor(account.notificationPreferences, account.notificationChannel)[categoryFor(event)];
  // Push is per device, not an account link: with no device push can reach
  // in this tenant there is nothing to deliver to, and the event stays in the
  // in-app history like any other.
  if (selected.includes('push') && !(await hasPushDevice(tx, businessId, account.userId))) {
    selected = selected.filter((channel) => channel !== 'push');
  }
  const channels = selected.length ? selected : ['in_app' as const];
  let primaryId: string | undefined;
  for (const channel of channels) {
    const status = channel === 'in_app' ? 'sent' : channel === 'telegram' && account.telegramChatId === null ? 'pending_link' : 'queued';
    const [row] = await tx.insert(notificationLog).values({
      businessId, recipientUserId: account.userId, eventType: event,
      payload: primaryId ? { ...payload, deliveryOf: primaryId } : payload,
      channel, status, sentAt: status === 'sent' ? new Date() : null,
    }).returning({ id: notificationLog.id });
    primaryId ??= row.id;
    if (channel === 'telegram' && account.telegramChatId !== null) {
      await enqueueTelegramDelivery(tx, { businessId, logId: row.id, chatId: account.telegramChatId, text });
    }
    if (channel === 'email') await enqueueJob(tx, 'notification-email', { businessId, logId: row.id, text });
    if (channel === 'push') await enqueueJob(tx, 'notification-push', { businessId, logId: row.id, text });
  }
}

/**
 * The door for a module that does not own `notification_log` (ADR 0057):
 * one event to these people, each through their own matrix and in their own
 * language, in the caller's transaction. Delivery is the queued jobs
 * `enqueueNotification` adds, never inline.
 */
export async function notifyUsers(tx: Tx, input: {
  businessId: string; event: string; payload: Record<string, unknown>; userIds: string[];
  text: (locale: 'en' | 'et') => string;
}): Promise<void> {
  if (input.userIds.length === 0) return;
  const accounts = await tx.select({
    userId: user.id, locale: user.locale, notificationChannel: user.notificationChannel,
    notificationPreferences: user.notificationPreferences, telegramChatId: user.telegramChatId,
  }).from(user).where(inArray(user.id, input.userIds));
  for (const { locale, ...account } of accounts) {
    await enqueueNotification(tx, {
      businessId: input.businessId, event: input.event, payload: input.payload, account,
      text: input.text(locale === 'en' ? 'en' : 'et'),
    });
  }
}
