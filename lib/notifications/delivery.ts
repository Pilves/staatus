import { and, eq, sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { notificationLog } from '../../db/schema';

/**
 * Records what became of one external-channel notification (ADR 0015).
 *
 * The row is written `queued` when the delivery job is enqueued and only this
 * function moves it on: `sent` when the provider acknowledged, `failed` when
 * pg-boss has no retries left. It runs in the worker, so it owns the tenant
 * transaction itself — which is why the job payload carries `businessId`.
 *
 * Email and WhatsApp reuse this the day they get a delivery job; nothing here
 * is Telegram-specific.
 */
export type DeliveryOutcome = 'sent' | 'failed';

/**
 * Why a delivery failed, as a short class the page can name. Never
 * the transport's own message: a provider error may quote the request, and a
 * Telegram request quotes the bot token.
 */
export type DeliveryErrorClass = 'unconfigured' | 'transport' | 'rejected' | 'expired' | 'unknown';

/** The part of a delivery payload that points back at the log row. */
export type DeliveryTarget = { logId?: string; businessId?: string };

export async function recordDeliveryOutcome(
  target: DeliveryTarget,
  outcome: DeliveryOutcome,
  error: DeliveryErrorClass = 'unknown',
): Promise<void> {
  const { logId, businessId } = target;
  // A job queued before ADR 0015 carries no row to point at. It still
  // delivers; its status stays whatever the old code wrote at enqueue time.
  if (!logId || !businessId) return;

  await withTenantContext(businessId, (tx) => tx
    .update(notificationLog)
    .set(outcome === 'sent' ? { status: 'sent', sentAt: new Date() }
      : { status: 'failed', payload: sql`${notificationLog.payload} || ${JSON.stringify({ error })}::jsonb` })
    // Only a queued row moves. `sent`, `failed` and `pending_link` are
    // terminal, so a redriven job cannot restamp a settled outcome.
    .where(and(
      eq(notificationLog.businessId, businessId),
      eq(notificationLog.id, logId),
      eq(notificationLog.status, 'queued'),
    )));
}
