/**
 * The platform's VAPID key pair. All three variables or nothing: the
 * push channel is hidden, never half-offered, when any one is missing.
 */
export type PushConfig = { publicKey: string; privateKey: string; subject: string };

export function pushConfig(): PushConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

/**
 * Push services the major browsers hand out endpoints on. The worker POSTs to
 * whatever endpoint a browser reported, so an unrestricted URL would let any
 * signed-in person point the worker at an arbitrary host.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

export function isPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === ''
      && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

/**
 * A phone running the Staatus app (ADR 0071). Its device token, as Expo's push
 * service names it, is kept in `push_subscription.endpoint` behind this prefix
 * with no keys: it is a device like a browser is, so erasure, the retention
 * sweep, the export and "whoever enabled it last owns it" already cover it.
 */
export const APP_PUSH_PREFIX = 'expo:';
