import type { NextRequest } from 'next/server';
import { createTranslator } from 'next-intl';
import { authJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';
import { sendTelegramMessage, verifyWebhookSecret } from '@/lib/telegram/api';
import { linkTelegramChat, parseStartCommand } from '@/lib/telegram/link';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

/**
 * Telegram Bot API webhook (the project documentation §3.7).
 *
 * Telegram posts cross-origin, so the same-origin guard that protects the
 * session-cookie routes cannot apply here. Authenticity comes from the secret
 * header registered with `setWebhook` instead, compared in constant time.
 *
 * Every authentic update answers 200 whatever it contained: Telegram retries
 * non-2xx replies, and a replayed or malformed `/start` is not worth retrying.
 * Nothing about the outcome is echoed back — the response body would otherwise
 * tell an attacker who guessed the secret whether a token was valid. The bot
 * tells the chat instead, with a separate sendMessage: Telegram shows a deep
 * link's `/start` without its token, so a silent bot looks broken.
 */
export async function POST(request: NextRequest) {
  if (!verifyWebhookSecret(request.headers.get('X-Telegram-Bot-Api-Secret-Token'))) {
    return authJson({ error: 'unauthorized' }, 401);
  }

  try {
    const start = parseStartCommand(await request.json().catch(() => null));
    if (start) {
      const linked = start.token === null ? null : await linkTelegramChat(start.token, start.chatId);
      await reply(start.chatId, linked ?? start.language, linked !== null);
    }
    return authJson({ ok: true });
  } catch {
    logAdminFailure('telegramWebhook');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

// A lost confirmation must not turn into a 503: Telegram would retry the
// update, and the token is already spent.
async function reply(chatId: number, locale: 'en' | 'et', linked: boolean) {
  const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'TelegramBot' });
  await sendTelegramMessage(chatId, t(linked ? 'linked' : 'notLinked')).catch(() => logAdminFailure('telegramWebhook'));
}
