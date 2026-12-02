import type { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client';
import { notificationChannelPreference, user } from '../../db/schema';
import { authorizeIdentity } from '../auth/access';
import { sessionCookieName } from '../auth/http';
import { validateSession } from '../auth/session';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';
import { createTelegramLink, type TelegramLink } from '../telegram/link';
import { notificationPreferencesSchema, preferencesFor, reminderLeads, welcomeChannels, welcomePreferences, type NotificationPreferences, type ReminderLead, type WelcomeChannel } from './preferences';
import { resolveChannel, type ChannelPreference } from './channel';
import { pushConfig } from './push-config';

/**
 * Notification preferences for the signed-in person
 * (the project documentation §3.7).
 *
 * The preference lives on the global `user` row, like the identity itself, so
 * these operations are not tenant-scoped reads. Tenant membership is still
 * required to reach them: the host must resolve to a business the caller
 * belongs to, which is why the access check below exists at all.
 */

export type SettingsRequest = {
  headers: Pick<Headers, 'get'>;
  cookies: Pick<NextRequest['cookies'], 'get'>;
};

export type SettingsError = 'not_found' | 'unauthorized' | 'forbidden' | 'invalid_request';

/** Channels a person can select before their delivery package exists. */
const COMING_SOON: ReadonlySet<ChannelPreference> = new Set(['whatsapp', 'google_calendar']);

const channelPreferenceSchema = z.object({
  channel: z.enum(notificationChannelPreference.enumValues),
}).strict();
const preferenceInput = z.object({
  preferences: notificationPreferencesSchema,
  // Absent keeps the lead time; null turns reminders off.
  shiftReminderMinutes: z.union([z.literal(60), z.literal(120), z.literal(720), z.literal(1440)]).nullable().optional(),
}).strict();

export type NotificationSettings = {
  preferences: NotificationPreferences;
  /** Minutes before a shift a reminder goes out; null is off. */
  shiftReminderMinutes: ReminderLead | null;
  channel: ChannelPreference;
  /** Address `email` delivery would use — already on the row, never asked for again. */
  email: string;
  telegramLinked: boolean;
  /** Web Push is offered only when the platform has a VAPID key pair. */
  pushAvailable: boolean;
  status: 'ready' | 'pending_link' | 'coming_soon';
};

/**
 * Any member of the tenant, not just owners. Mirrors `ownerAccess`: the actual
 * host is reparsed and membership rechecked per call, so neither a spoofed
 * tenant header nor a revoked membership reaches this data. The user id comes
 * from the session cookie and is never read from the request body.
 */
export async function memberAccess(
  request: SettingsRequest,
): Promise<{ userId: string; businessId: string } | { error: SettingsError }> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return { error: 'not_found' };
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return { error: 'not_found' };

  const token = request.cookies.get(sessionCookieName())?.value;
  const identity = token ? await validateSession(token) : null;
  if (!identity) return { error: 'unauthorized' };
  if (identity.isPlatformAdmin) return { error: 'forbidden' };

  const access = await authorizeIdentity(identity, { kind: 'tenant', businessId });
  if (!access || access.kind !== 'tenant') return { error: 'forbidden' };
  return { userId: identity.id, businessId };
}

function describeSettings(account: {
  notificationPreferences: unknown;
  shiftReminderMinutes: number | null;
  notificationChannel: ChannelPreference;
  telegramChatId: number | null;
  email: string;
}): NotificationSettings {
  const decision = resolveChannel(account);
  return {
    preferences: preferencesFor(account.notificationPreferences, account.notificationChannel),
    shiftReminderMinutes: reminderLeads.find((lead) => lead === account.shiftReminderMinutes) ?? null,
    channel: account.notificationChannel,
    email: account.email,
    telegramLinked: account.telegramChatId !== null,
    pushAvailable: pushConfig() !== null,
    status: decision.kind === 'pending_link'
      ? 'pending_link'
      : COMING_SOON.has(account.notificationChannel) ? 'coming_soon' : 'ready',
  };
}

const columns = {
  notificationPreferences: user.notificationPreferences,
  shiftReminderMinutes: user.shiftReminderMinutes,
  notificationChannel: user.notificationChannel,
  telegramChatId: user.telegramChatId,
  email: user.email,
};

export async function readNotificationSettings(
  request: SettingsRequest,
): Promise<{ settings: NotificationSettings } | { error: SettingsError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;
  return readSettingsOf(access.userId);
}

/**
 * The settings of a login whose authority the caller has already established:
 * the session above, or an employee's own connected app (ADR 0069).
 */
export async function readSettingsOf(userId: string): Promise<{ settings: NotificationSettings } | { error: SettingsError }> {
  const [account] = await db.select(columns).from(user).where(eq(user.id, userId)).limit(1);
  return account ? { settings: describeSettings(account) } : { error: 'not_found' };
}

export async function saveNotificationChannel(
  request: SettingsRequest,
  body: unknown,
): Promise<{ settings: NotificationSettings } | { error: SettingsError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;
  return saveSettingsOf(access.userId, body);
}

/** `saveNotificationChannel` for a login whose authority the caller has already established, as `readSettingsOf`. */
export async function saveSettingsOf(userId: string, body: unknown): Promise<{ settings: NotificationSettings } | { error: SettingsError }> {
  const parsed = z.union([preferenceInput, channelPreferenceSchema]).safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };

  const [account] = await db
    .update(user)
    .set('preferences' in parsed.data
      ? { notificationPreferences: parsed.data.preferences, updatedAt: new Date(),
        ...(parsed.data.shiftReminderMinutes === undefined ? {} : { shiftReminderMinutes: parsed.data.shiftReminderMinutes }) }
      : { notificationChannel: parsed.data.channel, notificationPreferences: null, updatedAt: new Date() })
    .where(eq(user.id, userId))
    .returning(columns);

  return account ? { settings: describeSettings(account) } : { error: 'not_found' };
}

/** Whether the welcome screen is still due: no matrix stored yet (a data marker, no seen flag). */
export async function welcomeDue(userId: string): Promise<boolean> {
  const [account] = await db.select({ preferences: user.notificationPreferences }).from(user).where(eq(user.id, userId)).limit(1);
  return account !== undefined && account.preferences === null;
}

export async function saveWelcomeChannel(
  request: SettingsRequest,
  channel: WelcomeChannel | null,
): Promise<{ settings: NotificationSettings } | { error: SettingsError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;
  if (channel !== null && !welcomeChannels.includes(channel)) return { error: 'invalid_request' };

  const [current] = await db.select({ channel: user.notificationChannel }).from(user).where(eq(user.id, access.userId)).limit(1);
  if (!current) return { error: 'not_found' };
  const [account] = await db
    .update(user)
    .set({ notificationPreferences: welcomePreferences(channel, current.channel), updatedAt: new Date() })
    .where(eq(user.id, access.userId))
    .returning(columns);

  return account ? { settings: describeSettings(account) } : { error: 'not_found' };
}

/** Issues the one-time `/start` deep link for the signed-in person. */
export async function requestTelegramLink(
  request: SettingsRequest,
): Promise<{ link: TelegramLink } | { error: SettingsError }> {
  const access = await memberAccess(request);
  if ('error' in access) return access;

  const link = await createTelegramLink(access.userId);
  return link ? { link } : { error: 'not_found' };
}
