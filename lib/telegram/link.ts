import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../db/client';
import { user } from '../../db/schema';
import { botUsername } from './api';

/**
 * One-time `/start` account link (the project documentation §3.7).
 *
 * The token is a bearer credential handed to the person, so only its digest is
 * stored — the same shape as password reset and owner invitations. Issuing a
 * new link replaces the previous digest, so at most one link is ever live.
 */
const TOKEN_TTL_MS = 20 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type TelegramLink = { url: string; expiresAt: Date };

/**
 * Issues a deep link for `userId`. The 43-character base64url token fits
 * Telegram's 64-character `start` payload limit with room to spare.
 */
export async function createTelegramLink(userId: string): Promise<TelegramLink | null> {
  const bot = botUsername();
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
  const [updated] = await db
    .update(user)
    .set({ telegramLinkTokenHash: digest(token), telegramLinkExpiresAt: expiresAt })
    .where(eq(user.id, userId))
    .returning({ id: user.id });

  return updated ? { url: `https://t.me/${bot}?start=${token}`, expiresAt } : null;
}

/**
 * Spends a token and stores the chat id. One statement, so a replayed `/start`
 * finds the digest already cleared and matches zero rows — the token cannot be
 * spent twice, and an expired one is never spent at all. Returns the linked
 * account's language for the bot's confirmation, or null when nothing linked.
 */
export async function linkTelegramChat(token: string, chatId: number): Promise<'en' | 'et' | null> {
  if (!tokenPattern.test(token) || !Number.isSafeInteger(chatId)) return null;

  const [linked] = await db
    .update(user)
    .set({
      telegramChatId: chatId,
      telegramLinkTokenHash: null,
      telegramLinkExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(and(
      eq(user.telegramLinkTokenHash, digest(token)),
      isNotNull(user.telegramLinkExpiresAt),
      gt(user.telegramLinkExpiresAt, sql`now()`),
    ))
    .returning({ locale: user.locale });

  if (!linked) return null;
  return linked.locale === 'en' ? 'en' : 'et';
}

/**
 * Parses a Bot API update. Any `/start` counts, so the bot can answer one
 * typed by hand; `token` is null unless it carries a well-formed payload.
 * `language` is the Telegram client's, for a reply to a chat with no account.
 */
export function parseStartCommand(update: unknown): { token: string | null; chatId: number; language: 'en' | 'et' } | null {
  const message = (update as { message?: { text?: unknown; chat?: { id?: unknown }; from?: { language_code?: unknown } } })?.message;
  const text = typeof message?.text === 'string' ? message.text : null;
  const chatId = typeof message?.chat?.id === 'number' ? message.chat.id : null;
  if (text === null || chatId === null || !Number.isSafeInteger(chatId)) return null;

  const command = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?$/.exec(text.trim());
  if (!command) return null;
  const token = command[1] !== undefined && tokenPattern.test(command[1]) ? command[1] : null;
  return { token, chatId, language: message?.from?.language_code === 'en' ? 'en' : 'et' };
}
