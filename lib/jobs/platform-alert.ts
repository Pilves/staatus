import { sendTelegramMessage } from '../telegram/api';

/**
 * Best-effort Telegram delivery for platform (ops) alerts — GDPR erasure
 * overdue, worker start/shutdown failures. Not a tenant notification: no
 * `notification_log` row, no pg-boss job, no tenant context. Sent directly
 * from the worker process to a single owner chat
 * (the project documentation §2.5).
 *
 * `TELEGRAM_OWNER_CHAT_ID` is optional. Missing or invalid: no-op, so a
 * business without it configured keeps exactly today's stderr-only behaviour.
 * A send failure is swallowed — an alerting side channel must never crash the
 * worker or block the stderr write / exit-code logic it sits alongside.
 */
export async function alertOwner(text: string): Promise<void> {
  const raw = process.env.TELEGRAM_OWNER_CHAT_ID;
  if (!raw) return;
  const chatId = Number(raw);
  if (!Number.isInteger(chatId)) return;
  try {
    await sendTelegramMessage(chatId, text);
  } catch {
    process.stderr.write('platform_alert_telegram_send_failed\n');
  }
}
