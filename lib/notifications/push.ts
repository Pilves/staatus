import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { agentGrant, pushSubscription, user } from '../../db/schema';
import type { Tx } from '@/db/tx';
import { notificationCategories, preferencesFor, type NotificationPreferences } from './preferences';
import { sessionCookieName } from '../auth/http';
import { hashToken, lockBrowserSession } from '../auth/session';
import { enqueueJob } from '../jobs/enqueue';
import { APP_PUSH_PREFIX, isPushEndpoint, pushConfig } from './push-config';
import { memberAccess, type SettingsError, type SettingsRequest } from './settings';

/**
 * "Push on this device" on Me. A subscription belongs to the
 * signed-in person in the tenant whose host they are on; the user id comes from
 * the session, never from the body. With no VAPID key pair every operation
 * answers `not_found`, as if the channel did not exist.
 */

const key = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/);
const endpoint = z.string().max(2048).refine(isPushEndpoint);
// `PushSubscription.toJSON` also carries `expirationTime`; unknown keys are dropped.
const subscriptionInput = z.object({
  endpoint,
  keys: z.object({ p256dh: key.min(40).max(200), auth: key.min(16).max(64) }),
});
const endpointInput = z.object({ endpoint });

type Result = { ok: true } | { error: SettingsError };

async function access(request: SettingsRequest) {
  if (!pushConfig()) return { error: 'not_found' as const };
  return memberAccess(request);
}

/** Lock the shared account row so concurrent preference edits are serialized. */
async function addPush(tx: Tx, userId: string, all: boolean) {
  const [account] = await tx.select({ preferences: user.notificationPreferences, channel: user.notificationChannel })
    .from(user).where(eq(user.id, userId)).for('update');
  if (!account) throw new Error('notification_account_missing');
  const preferences = preferencesFor(account.preferences, account.channel);
  const next = Object.fromEntries(notificationCategories.map(category => {
    const channels = preferences[category];
    return [category, (all || channels.length === 0) && !channels.includes('push') ? [...channels, 'push'] : channels];
  })) as NotificationPreferences;
  await tx.update(user).set({ notificationPreferences: next, updatedAt: new Date() }).where(eq(user.id, userId));
}

/** Explicitly add push to every category, keeping other channels. */
export async function enablePushForAll(request: SettingsRequest): Promise<Result> {
  const member = await access(request);
  if ('error' in member) return member;
  await withTenantContext(member.businessId, tx => addPush(tx, member.userId, true));
  return { ok: true };
}

export async function savePushSubscription(request: SettingsRequest, body: unknown): Promise<Result> {
  const member = await access(request);
  if ('error' in member) return member;
  const parsed = subscriptionInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { endpoint: url, keys } = parsed.data;

  // One endpoint is one browser profile. Whoever enabled push on it last owns
  // it, so a shared device never keeps delivering the previous person's news.
  return withTenantContext(member.businessId, async (tx) => {
    const session = request.cookies.get(sessionCookieName())?.value;
    if (!session || !await lockBrowserSession(tx, member.userId, hashToken(session))) return { error: 'unauthorized' as const };
    await addPush(tx, member.userId, false);
    await tx.insert(pushSubscription)
      .values({ businessId: member.businessId, userId: member.userId, endpoint: url, p256dh: keys.p256dh, auth: keys.auth })
      .onConflictDoUpdate({
        target: [pushSubscription.businessId, pushSubscription.endpoint],
        set: { userId: member.userId, p256dh: keys.p256dh, auth: keys.auth, createdAt: new Date(), lastSuccessAt: null },
      });
    return { ok: true as const };
  });
}

export async function deletePushSubscription(request: SettingsRequest, body: unknown): Promise<Result> {
  const member = await access(request);
  if ('error' in member) return member;
  const parsed = endpointInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };

  await withTenantContext(member.businessId, (tx) => tx.delete(pushSubscription).where(and(
    eq(pushSubscription.businessId, member.businessId),
    eq(pushSubscription.userId, member.userId),
    eq(pushSubscription.endpoint, parsed.data.endpoint),
  )));
  return { ok: true };
}

/**
 * Sign-out forgets this browser for the person signing out, so a shared device
 * stops receiving their news. Runs whether or not push is configured, deletes
 * only the one endpoint the browser reported, and does nothing when it is
 * missing or malformed — never "all of this person's devices".
 */
export async function forgetPushDevice(request: SettingsRequest, body: unknown): Promise<void> {
  const parsed = endpointInput.safeParse(body);
  if (!parsed.success) return;
  const member = await memberAccess(request);
  if ('error' in member) return;
  await withTenantContext(member.businessId, (tx) => tx.delete(pushSubscription).where(and(
    eq(pushSubscription.businessId, member.businessId),
    eq(pushSubscription.userId, member.userId),
    eq(pushSubscription.endpoint, parsed.data.endpoint),
  )));
}

/** Queues one test message to this device only; it leaves no inbox item. */
export async function sendTestPush(request: SettingsRequest, body: unknown): Promise<Result> {
  const member = await access(request);
  if ('error' in member) return member;
  const parsed = endpointInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(member.businessId, async (tx) => {
    const [row] = await tx.select({ id: pushSubscription.id }).from(pushSubscription).where(and(
      eq(pushSubscription.businessId, member.businessId),
      eq(pushSubscription.userId, member.userId),
      eq(pushSubscription.endpoint, parsed.data.endpoint),
    ));
    if (!row) return { error: 'not_found' as const };
    await enqueueJob(tx, 'notification-push', { businessId: member.businessId, subscriptionId: row.id, test: true });
    return { ok: true as const };
  });
}

const appToken = z.string().regex(/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,128}\]$/);

/**
 * Turns notifications on for one phone. The caller has already established
 * the login: the employee's own connected app (ADR 0069). No VAPID key pair
 * is needed; the phone is reached through Expo, not Web Push.
 */
export async function saveAppPushToken(holder: { businessId: string; userId: string; grantId: string }, token: unknown): Promise<Result> {
  const parsed = appToken.safeParse(token);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(holder.businessId, async (tx) => {
    // Match the account-wide sweep's order: login, then grant, then device.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, holder.userId)).for('update');
    const [live] = await tx.select({ id: agentGrant.id }).from(agentGrant).where(and(
      eq(agentGrant.id, holder.grantId), eq(agentGrant.businessId, holder.businessId),
      eq(agentGrant.userId, holder.userId), isNull(agentGrant.revokedAt),
    )).for('share');
    if (!live) return { error: 'unauthorized' as const };
    await addPush(tx, holder.userId, false);
    await tx.insert(pushSubscription)
      .values({ businessId: holder.businessId, userId: holder.userId, endpoint: `${APP_PUSH_PREFIX}${parsed.data}`, p256dh: '', auth: '' })
      .onConflictDoUpdate({
        target: [pushSubscription.businessId, pushSubscription.endpoint],
        set: { userId: holder.userId, createdAt: new Date(), lastSuccessAt: null },
      });
    return { ok: true as const };
  });
}

/** Turns them off for that phone only; a token that is not the holder's deletes nothing. */
export async function deleteAppPushToken(holder: { businessId: string; userId: string }, token: unknown): Promise<Result> {
  const parsed = appToken.safeParse(token);
  if (!parsed.success) return { error: 'invalid_request' };
  await withTenantContext(holder.businessId, (tx) => tx.delete(pushSubscription).where(and(
    eq(pushSubscription.businessId, holder.businessId),
    eq(pushSubscription.userId, holder.userId),
    eq(pushSubscription.endpoint, `${APP_PUSH_PREFIX}${parsed.data}`),
  )));
  return { ok: true };
}

/** Removes the person's web and app endpoints from this workplace during account-wide sign-out. */
export async function forgetUserPushDevices(tx: Tx, businessId: string, userId: string) {
  await tx.delete(pushSubscription).where(and(eq(pushSubscription.businessId, businessId), eq(pushSubscription.userId, userId)));
}
