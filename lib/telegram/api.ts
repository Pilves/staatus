import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Bot API client (the project documentation §3.7). `fetch` only — the
 * Bot API is one POST per call and a client library would earn nothing.
 *
 * The bot token is a bearer credential that sits in the request *path*, so it
 * must never reach a log, an error message or a persisted job failure. Every
 * throw below carries a fixed code and nothing else.
 */
const TELEGRAM_API = 'https://api.telegram.org';
const SEND_TIMEOUT_MS = 10_000;

/** Telegram's own cap on a sendMessage body. */
export const MAX_MESSAGE_LENGTH = 4096;

function botToken(): string {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('telegram_not_configured');
  return token;
}

/** Bot username for the `t.me` deep link — public, unlike the token. */
export function botUsername(): string {
  const username = z.string().regex(/^[A-Za-z0-9_]{5,32}$/).safeParse(process.env.TELEGRAM_BOT_USERNAME);
  if (!username.success) throw new Error('telegram_not_configured');
  return username.data;
}

/**
 * Compares the webhook's secret header with the configured secret in constant
 * time. Telegram sends the secret on every update, so a timing oracle here
 * would leak it to anyone who can reach the route.
 */
export function verifyWebhookSecret(header: string | null): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Sends one message to a chat. Throws a fixed code so pg-boss retries it. */
export async function sendTelegramMessage(chatId: number, text: string): Promise<void> {
  const url = `${TELEGRAM_API}/bot${botToken()}/sendMessage`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_notification: false }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Never re-raise the cause: an undici error quotes the request URL, token included.
    throw new Error('telegram_send_failed');
  }
  if (!response.ok) throw new Error('telegram_send_failed');
}
