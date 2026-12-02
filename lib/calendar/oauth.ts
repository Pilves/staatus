import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { googleConfig, startParameters, type GoogleConfig } from '../auth/google';

export const CALENDAR_CALLBACK = '/api/auth/google/calendar/callback';
export const CALENDAR_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.app.created', 'https://www.googleapis.com/auth/calendar.acls'];
export function calendarOAuthConfig(): GoogleConfig | null {
  const config = googleConfig();
  if (!config || !/^[a-f0-9]{64}$/i.test(process.env.GOOGLE_CALENDAR_TOKEN_KEY ?? '')) return null;
  return { ...config, redirectUri: config.redirectUri.replace('/api/auth/google/callback', CALENDAR_CALLBACK) };
}

/** Ciphertext is bound to its tenant; copying it to another business cannot decrypt it. */
export function sealToken(businessId: string, token: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.GOOGLE_CALENDAR_TOKEN_KEY ?? '', 'hex'), nonce);
  cipher.setAAD(Buffer.from(`olek-calendar-v1:${businessId}`));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', nonce.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}
export function openToken(businessId: string, value: string): string {
  try {
    const [version, nonce, tag, data] = value.split('.');
    if (version !== 'v1') throw new Error();
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.GOOGLE_CALENDAR_TOKEN_KEY ?? '', 'hex'), Buffer.from(nonce, 'base64url'));
    cipher.setAAD(Buffer.from(`olek-calendar-v1:${businessId}`));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString('utf8');
  } catch { throw new Error('calendar_credentials_unavailable'); }
}

/**
 * The pages a connection may return to: the setup checklist or Settings. A
 * fixed list, not a validated path, so the callback can never be sent off-site.
 */
const CALENDAR_RETURNS = ['/owner', '/owner/setup'] as const;
export type CalendarReturn = (typeof CALENDAR_RETURNS)[number];
export function calendarReturn(value: unknown): CalendarReturn {
  return CALENDAR_RETURNS.find((path) => path === value) ?? '/owner/setup';
}
/** Where the callback lands. A different account is explained against the account Settings shows. */
export function calendarResultPath(returnTo: CalendarReturn, result: 'connected' | 'failed' | 'differentAccount') {
  return returnTo === '/owner' && result !== 'differentAccount' ? `/owner?calendar=${result}` : `/owner/setup?section=calendar&calendar=${result}`;
}

// `returnTo` is optional so an attempt signed before it existed still finishes.
const attemptSchema = z.object({ state: z.string(), nonce: z.string(), codeVerifier: z.string(), businessId: z.string().uuid(), userId: z.string().uuid(), sessionHash: z.string(), expires: z.number(), returnTo: z.enum(CALENDAR_RETURNS).optional() });
export type CalendarAttempt = z.infer<typeof attemptSchema>;
const sign = (config: GoogleConfig, value: string) => createHmac('sha256', config.clientSecret).update(`calendar:${value}`).digest('base64url');
export function packAttempt(config: GoogleConfig, attempt: CalendarAttempt): string {
  const data = Buffer.from(JSON.stringify(attempt)).toString('base64url');
  return `${data}.${sign(config, data)}`;
}
export function readAttempt(config: GoogleConfig, cookie: string | undefined): CalendarAttempt | null {
  try {
    const [data, signature] = (cookie ?? '').split('.');
    const expected = Buffer.from(sign(config, data));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
    const parsed = attemptSchema.parse(JSON.parse(Buffer.from(data, 'base64url').toString()));
    return parsed.expires > Date.now() ? parsed : null;
  } catch { return null; }
}
/** Separate signing key purpose prevents a sign-in state from becoming a calendar connection. */
export const calendarStateConfig = (config: GoogleConfig) => ({ ...config, clientSecret: sign(config, 'state') });
export function startCalendar(config: GoogleConfig, label: string, identity: { businessId: string; userId: string }, sessionToken: string, returnTo: CalendarReturn = '/owner/setup', locale?: string) {
  const start = startParameters(calendarStateConfig(config), label);
  const url = new URL(start.authorizationUrl);
  url.searchParams.set('scope', CALENDAR_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  // The consent screen follows the UI language rather than the Google account's.
  if (locale) url.searchParams.set('hl', locale);
  return { url: url.toString(), cookie: packAttempt(config, { ...start, ...identity, sessionHash: createHash('sha256').update(sessionToken).digest('hex'), expires: Date.now() + 600_000, returnTo }) };
}

const tokens = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), id_token: z.string().optional(), scope: z.string().optional() });
export class CalendarReconnectRequired extends Error { constructor() { super('calendar_reconnect_required'); } }
export async function calendarTokenRequest(config: GoogleConfig, parameters: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...parameters }), cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  } catch { throw new Error('calendar_token_failed'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (data?.error === 'invalid_grant') throw new CalendarReconnectRequired();
    throw new Error('calendar_token_failed');
  }
  const parsed = tokens.safeParse(data);
  if (!parsed.success) throw new Error('calendar_token_failed');
  return parsed.data;
}
