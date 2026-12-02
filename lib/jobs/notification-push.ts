import { leftBy } from '@/lib/people/left';
import type { PgBoss } from 'pg-boss';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createTranslator } from 'next-intl';
import webpush from 'web-push';
import { withTenantContext } from '@/db/client';
import { pushSubscription } from '@/db/schema';
import { recordDeliveryOutcome, type DeliveryErrorClass } from '@/lib/notifications/delivery';
import { APP_PUSH_PREFIX, pushConfig } from '@/lib/notifications/push-config';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

export const NOTIFICATION_PUSH_QUEUE = 'notification-push';

const uuid = z.string().uuid();
const logPayload = z.object({ businessId: uuid, logId: uuid, text: z.string().min(1).max(4096) }).strict();
const testPayload = z.object({ businessId: uuid, subscriptionId: uuid, test: z.literal(true) }).strict();

type Target = {
  locale: 'en' | 'et';
  eventType: string | null;
  subscriptions: { id: string; endpoint: string; p256dh: string; auth: string }[];
};

/**
 * Who a job reaches, read under the tenant context. A log job reaches every
 * device the recipient enabled in this tenant; a test job only the one device.
 * Both require the person to still be a member here.
 */
async function readTarget(businessId: string, ref: { logId: string } | { subscriptionId: string }): Promise<Target | null> {
  return withTenantContext(businessId, async (tx) => {
    const [owner] = (await tx.execute<{ user_id: string; locale: string | null; event_type: string | null }>('logId' in ref ? sql`
      select n.recipient_user_id as user_id, u.locale, n.event_type from scheduling.notification_log n
      join public."user" u on u.id = n.recipient_user_id
      join public.membership m on m.user_id = u.id and m.business_id = n.business_id
      where n.business_id = ${businessId} and n.id = ${ref.logId} and n.channel = 'push' and n.status = 'queued'
        and not exists (select 1 from public.employee e where e.business_id=n.business_id and e.user_id=n.recipient_user_id and ${leftBy('e', sql`now()`)})
    ` : sql`
      select s.user_id, u.locale, null as event_type from scheduling.push_subscription s
      join public."user" u on u.id = s.user_id
      join public.membership m on m.user_id = u.id and m.business_id = s.business_id
      where s.business_id = ${businessId} and s.id = ${ref.subscriptionId}
        and not exists (select 1 from public.employee e where e.business_id=s.business_id and e.user_id=s.user_id and ${leftBy('e', sql`now()`)})
    `)).rows;
    if (!owner) return null;
    const subscriptions = await tx.select({
      id: pushSubscription.id, endpoint: pushSubscription.endpoint, p256dh: pushSubscription.p256dh, auth: pushSubscription.auth,
    }).from(pushSubscription).where(and(
      eq(pushSubscription.businessId, businessId),
      eq(pushSubscription.userId, owner.user_id),
      ...('subscriptionId' in ref ? [eq(pushSubscription.id, ref.subscriptionId)] : []),
    ));
    return { locale: owner.locale === 'en' ? 'en' : 'et', eventType: owner.event_type, subscriptions };
  });
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/**
 * Sends to phones running the app through Expo's push service (ADR 0071),
 * one request for all of the person's phones. Expo is one more party in the
 * path, so a notification carries its headline and where to open, never the
 * sentence with the location and dates; the app reads that itself. A ticket
 * saying the device is not registered means the app was removed.
 */
async function sendToPhones(tokens: { id: string; endpoint: string }[], message: { title: string; body?: string; url: string }) {
  const sent: string[] = [];
  const gone: string[] = [];
  let retryable = false;
  try {
    const accessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
      body: JSON.stringify(tokens.map((token) => ({
        to: token.endpoint.slice(APP_PUSH_PREFIX.length), title: message.title, ...(message.body ? { body: message.body } : {}), data: { url: message.url }, sound: 'default',
      }))),
      signal: AbortSignal.timeout(10_000),
    });
    const tickets = response.ok ? ((await response.json()) as { data?: { status?: string; details?: { error?: string } }[] }).data : undefined;
    tokens.forEach((token, index) => {
      const ticket = tickets?.[index];
      if (ticket?.status === 'ok') sent.push(token.id);
      else if (ticket?.details?.error === 'DeviceNotRegistered') gone.push(token.id);
      else retryable = true;
    });
  } catch {
    retryable = true;
  }
  return { sent, gone, retryable };
}

/**
 * Sends one notification (or one test) to the person's devices: browsers
 * through Web Push, phones with the app through Expo.
 *
 * A browser's payload is a title, a short body and a same-origin path — the
 * same words the in-app item and the other channels already carry, nothing
 * more. A 404 or 410 means the browser dropped the subscription, so the row
 * is deleted. Any device accepting it makes the delivery `sent`; if none
 * accepted and one failed for another reason, the job throws so pg-boss
 * retries it.
 */
export async function deliverNotificationPush(data: unknown, attempt?: { retryCount: number; retryLimit: number }) {
  const log = logPayload.safeParse(data);
  const payload = log.success ? log.data : testPayload.parse(data);
  const record = async (outcome: 'sent' | 'failed', error?: DeliveryErrorClass) => { if (log.success) await recordDeliveryOutcome(log.data, outcome, error); };
  let failure: DeliveryErrorClass = 'transport';
  try {
    const target = await readTarget(payload.businessId, 'logId' in payload ? { logId: payload.logId } : { subscriptionId: payload.subscriptionId });
    if (!target) { await record('failed'); return; }
    const phones = target.subscriptions.filter((subscription) => subscription.endpoint.startsWith(APP_PUSH_PREFIX));
    const config = pushConfig();
    // Browsers need the key pair; without it they are left alone, and only a person with no phone has nothing to reach.
    const browsers = config ? target.subscriptions.filter((subscription) => !subscription.endpoint.startsWith(APP_PUSH_PREFIX)) : [];
    if (!config && phones.length === 0) { failure = 'unconfigured'; throw new Error('push_not_configured'); }

    const messages = target.locale === 'en' ? en : et;
    const events = createTranslator({ locale: target.locale, messages, namespace: 'EmployeeNotifications' });
    const t = createTranslator({ locale: target.locale, messages, namespace: 'NotificationPush' });
    const message = 'text' in payload
      ? { title: events(`event_${String(target.eventType)}` as Parameters<typeof events>[0]), body: payload.text.slice(0, 240), url: '/employee/notifications' }
      : { title: t('testTitle'), body: t('testBody'), url: '/employee/preferences' };
    const body = JSON.stringify(message);

    // A test's words are the platform's own; a notification's sentence stays off the third party.
    const phoneResult = phones.length ? await sendToPhones(phones, 'text' in payload ? { title: message.title, url: message.url } : message) : { sent: [], gone: [], retryable: false };
    const sent: string[] = phoneResult.sent;
    const gone: string[] = phoneResult.gone;
    let retryable = phoneResult.retryable;
    for (const subscription of browsers) {
      try {
        await webpush.sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          body,
          { vapidDetails: config!, TTL: 24 * 60 * 60, timeout: 10_000 },
        );
        sent.push(subscription.id);
      } catch (error) {
        const status = (error as { statusCode?: unknown }).statusCode;
        if (status === 404 || status === 410) gone.push(subscription.id);
        else retryable = true;
      }
    }

    await withTenantContext(payload.businessId, async (tx) => {
      if (gone.length) await tx.delete(pushSubscription)
        .where(and(eq(pushSubscription.businessId, payload.businessId), inArray(pushSubscription.id, gone)));
      if (sent.length) await tx.update(pushSubscription).set({ lastSuccessAt: new Date() })
        .where(and(eq(pushSubscription.businessId, payload.businessId), inArray(pushSubscription.id, sent)));
    });
    if (sent.length) await record('sent');
    else if (retryable) throw new Error('push_delivery_failed');
    // Every device the person had is gone: nothing retries, and the page says so.
    else await record('failed', gone.length ? 'expired' : 'unknown');
  } catch {
    if (attempt && attempt.retryCount >= attempt.retryLimit) await record('failed', failure);
    throw new Error('notification_push_delivery_failed');
  }
}

export async function registerNotificationPushHandler(boss: PgBoss) {
  await boss.work(NOTIFICATION_PUSH_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2, includeMetadata: true }, async (jobs) => {
    for (const job of jobs) await deliverNotificationPush(job.data, job);
  });
}
