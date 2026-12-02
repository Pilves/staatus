import { clearSnapshots } from '@/lib/pwa/snapshot';

/** This browser's push subscription, or null where there is none or it cannot be read. */
export async function pushSubscription(): Promise<PushSubscription | null> {
  try {
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : undefined;
    return registration ? await registration.pushManager.getSubscription() : null;
  } catch {
    return null;
  }
}

/**
 * Ends this browser's session and moves to the login page; false when the
 * route refused, so the caller can say so. Shared by the account menu and the
 * employee Me page.
 */
export async function signOut(): Promise<boolean> {
  // First, whatever the answer: the next person on this device must not
  // find this one's shifts on the offline page.
  clearSnapshots();
  // The route answers JSON, not a redirect, so the navigation is ours. A full
  // load rather than router.push: the client router cache still holds the
  // signed-in pages.
  // This browser stops receiving the person's push notifications: the server
  // forgets the endpoint, and the browser drops the subscription.
  const subscription = await pushSubscription();
  const response = await fetch('/api/auth/logout', subscription
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: subscription.endpoint }) }
    : { method: 'POST' }).catch(() => null);
  if (!response?.ok) return false;
  await subscription?.unsubscribe().catch(() => false);
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign('/login');
  return true;
}

/** Moves this browser to another of the person's workplaces; false when no handoff was issued. */
export async function switchWorkplace(businessId: string): Promise<boolean> {
  // The other workplace is another host with its own session cookie; the
  // route answers the one-time URL that signs this browser in there.
  const response = await fetch('/api/auth/workplace', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ businessId }),
  }).catch(() => null);
  const body = response?.ok ? await response.json().catch(() => null) as { url?: string } | null : null;
  if (!body?.url) return false;
  window.location.assign(body.url);
  return true;
}
