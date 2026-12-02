import { and, eq, gt, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { z } from 'zod';
import { db, withTenantContext } from '../../db/client';
import { notificationLog, user } from '../../db/schema';
import en from '@/messages/en.json';
import et from '@/messages/et.json';
import type { DeliveryErrorClass } from './delivery';
import { enqueueNotification, hasPushDevice } from './enqueue';
import { memberAccess, type SettingsError, type SettingsRequest } from './settings';

/**
 * "Send a test" on Me → Notifications (§3.7). A test is an ordinary
 * `channel_test` event on the one channel asked for: it writes a log row and
 * rides the same queue as a real event, so what it proves is the consumer.
 */
export const CHANNEL_TEST_EVENT = 'channel_test';
const RATE_LIMIT_MS = 60_000;
const testInput = z.object({ channel: z.enum(['email', 'telegram', 'push']) }).strict();
const errorClasses: DeliveryErrorClass[] = ['unconfigured', 'transport', 'rejected', 'expired', 'unknown'];

export type ChannelOutcome = { status: 'queued' | 'sent' | 'failed'; at: string; error: DeliveryErrorClass | null };
export type ChannelOutcomes = Partial<Record<'email' | 'telegram' | 'push', ChannelOutcome>>;
export type ChannelTestError = SettingsError | 'pending_link' | 'rate_limited';

/** The newest delivery on each external channel, test or real; `pending_link` rows never left the app. */
export async function readChannelOutcomes(request: SettingsRequest): Promise<{ outcomes: ChannelOutcomes } | { error: SettingsError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;
  const rows = await withTenantContext(access.businessId, async (tx) => (await tx.execute<{
    channel: 'email' | 'telegram' | 'push'; status: 'queued' | 'sent' | 'failed'; at: Date | string; error: string | null;
  }>(sql`
    select distinct on (channel) channel, status, coalesce(sent_at, created_at) as at, payload->>'error' as error
    from scheduling.notification_log
    where business_id = ${access.businessId} and recipient_user_id = ${access.userId}
      and channel in ('email', 'telegram', 'push') and status in ('queued', 'sent', 'failed')
    order by channel, created_at desc, id desc
  `)).rows);
  const outcomes: ChannelOutcomes = {};
  for (const row of rows) {
    outcomes[row.channel] = {
      status: row.status, at: new Date(row.at).toISOString(),
      error: row.status === 'failed' ? errorClasses.find((value) => value === row.error) ?? 'unknown' : null,
    };
  }
  return { outcomes };
}

export async function sendChannelTest(request: SettingsRequest, body: unknown): Promise<{ ok: true } | { error: ChannelTestError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;
  const parsed = testInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { channel } = parsed.data;

  const [account] = await db.select({
    userId: user.id, locale: user.locale, notificationChannel: user.notificationChannel,
    notificationPreferences: user.notificationPreferences, telegramChatId: user.telegramChatId,
  }).from(user).where(eq(user.id, access.userId)).limit(1);
  if (!account) return { error: 'not_found' };
  // The page shows the link prompt instead; a `pending_link` row would prove nothing.
  if (channel === 'telegram' && account.telegramChatId === null) return { error: 'pending_link' };

  const locale = account.locale === 'en' ? 'en' : 'et';
  const messages = locale === 'en' ? en : et;
  const t = createTranslator({ locale, messages, namespace: 'EmployeeNotifications' });
  const text = t('channelTestText', { channel: createTranslator({ locale, messages, namespace: 'Notifications' })(channel) });

  return withTenantContext(access.businessId, async (tx) => {
    // Same rule as delivery: without a key pair or an enabled device the push row would never be written.
    if (channel === 'push' && !(await hasPushDevice(tx, access.businessId, access.userId))) {
      return { error: 'pending_link' as const };
    }
    // One test per channel per minute, read from the log itself: no state to lose on a restart.
    const [recent] = await tx.select({ id: notificationLog.id }).from(notificationLog).where(and(
      eq(notificationLog.businessId, access.businessId), eq(notificationLog.recipientUserId, access.userId),
      eq(notificationLog.eventType, CHANNEL_TEST_EVENT), eq(notificationLog.channel, channel),
      gt(notificationLog.createdAt, new Date(Date.now() - RATE_LIMIT_MS)),
    )).limit(1);
    if (recent) return { error: 'rate_limited' as const };
    await enqueueNotification(tx, { businessId: access.businessId, event: CHANNEL_TEST_EVENT, payload: {}, text, account, channels: [channel] });
    return { ok: true as const };
  });
}
