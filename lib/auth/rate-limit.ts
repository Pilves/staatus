import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// Login counts failures, not attempts (OWNER-1): a café signing in at shift start is
// six correct passwords from one address, and a correct password must never be turned
// away because colleagues were quick before. Five wrong passwords lock the address
// being guessed, wherever the guesses come from; the per-client ceiling is a backstop
// against one client walking many addresses, so it sits far above a person's typos.
const LOGIN_MAX_FAILURES = 5;
export const LOGIN_MAX_CLIENT_FAILURES = 30;
// Callers that supply no usable address cannot be told apart, so they necessarily share
// one bucket. A five-attempt allowance there would make the first five requests an auth
// outage for everyone; this bounds their total abuse instead.
const POOLED_MAX_ATTEMPTS = 100;
// Without proxy trust the per-caller key is a header the caller controls, so rotating it
// would otherwise walk past every per-caller bucket. This backstop bounds the untrusted
// population per endpoint. It sits far above legitimate traffic and far below what bcrypt
// cost 12 alone would allow, and it is a degraded mode: TRUST_PROXY_HEADERS=true is the
// real protection. It is not applied when the proxy is trusted, where it would hand any
// client a lever to lock out every user by spending it deliberately.
const UNTRUSTED_TOTAL_ATTEMPTS = 1_000;
const MAX_KEYS = 10_000;
const POOLED = 'pooled';
// Operations API: per token, not per address, because one agent
// speaks from wherever it runs and one token is one principal. Generous for a
// person's agent, far below what a leaked token could do with no limit.
const TOKEN_MAX_REQUESTS = 600;

type Entry = { count: number; expiresAt: number };
// Per caller: attacker-influenced cardinality, so bounded by MAX_KEYS and evictable.
const clients = new Map<string, Entry>();
// Per endpoint: cardinality is the four literal endpoint names in app/api/auth, so this
// is never evicted — losing an entry here would reset the backstop under the very flood
// it exists to bound.
const untrustedTotals = new Map<string, Entry>();
// Per API token: cardinality is the number of live tokens, bounded like `clients`.
const tokens = new Map<string, Entry>();
// Per login address: attacker-chosen cardinality, so bounded and evictable like
// `clients`. Keyed on a hash so the table never holds an address in the clear.
const accounts = new Map<string, Entry>();

// X-Real-IP is the caller's real address only behind a proxy that overwrites it, which is
// what TRUST_PROXY_HEADERS asserts. Untrusted it is still the only thing separating
// callers, so it partitions buckets without being treated as authority: a forged header
// evades that caller's own bucket, which the untrusted backstop above bounds, and which
// is the deliberate trade for never letting one client lock every user out of login.
// X-Forwarded-For is never read.
//
// Behind Cloudflare the proxy's X-Real-IP is a Cloudflare edge address, which changes
// between requests, so no caller ever reaches its own limit. TRUST_PROXY_HEADERS=cloudflare
// keys on CF-Connecting-IP instead, which Cloudflare overwrites with the real client. That
// header is only authority when the origin accepts traffic from Cloudflare alone; reachable
// directly, a caller sets it itself.
function clientId(request: Request): string {
  const header = process.env.TRUST_PROXY_HEADERS === 'cloudflare' ? 'cf-connecting-ip' : 'x-real-ip';
  const suppliedIp = request.headers.get(header) ?? '';
  return isIP(suppliedIp) ? suppliedIp : POOLED;
}

// Every window is the same length and no entry is reinserted or extended, so insertion
// order is expiry order and the sweep can stop at the first entry that is still live.
// Under a flood eviction holds the table at MAX_KEYS, where a full scan per request would
// itself be the denial of service this limiter is meant to prevent.
function sweep(table: Map<string, Entry>, now: number): void {
  for (const [key, entry] of table) {
    if (entry.expiresAt > now) break;
    table.delete(key);
  }
}

function verdict(table: Map<string, Entry>, key: string, maxAttempts: number, now: number) {
  const entry = table.get(key);
  if (entry && entry.count >= maxAttempts) {
    return { allowed: false, retryAfter: Math.ceil((entry.expiresAt - now) / 1000) };
  }
  return { allowed: true, retryAfter: 0 };
}

function record(table: Map<string, Entry>, key: string, now: number, evictable: boolean): void {
  const entry = table.get(key);
  if (entry) {
    entry.count += 1;
    return;
  }

  // At capacity, evict the entry closest to expiry rather than denying every new caller:
  // failing closed here turns a high-cardinality flood into a full auth outage. The cost
  // is that such a flood can reset an evicted caller's quota before its window ends.
  if (evictable && table.size >= MAX_KEYS) {
    const oldest = table.keys().next();
    if (!oldest.done) table.delete(oldest.value);
  }
  table.set(key, { count: 1, expiresAt: now + WINDOW_MS });
}

function consume(table: Map<string, Entry>, key: string, maxAttempts: number, now: number, evictable: boolean) {
  const result = verdict(table, key, maxAttempts, now);
  if (result.allowed) record(table, key, now, evictable);
  return result;
}

function proxyTrusted(): boolean {
  const trust = process.env.TRUST_PROXY_HEADERS;
  return trust === 'true' || trust === 'cloudflare';
}

// Single-process deployment only; move this state to shared storage before scaling out.
// `maxAttempts` raises the per-caller allowance for a lookup that runs as someone types
// (the account request's address check); credential endpoints keep the default.
export function checkAuthRateLimit(request: Request, endpoint: string, maxAttempts = MAX_ATTEMPTS): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  sweep(clients, now);

  const client = clientId(request);
  const perClient = consume(
    clients,
    `${endpoint}:${client}`,
    client === POOLED ? Math.max(POOLED_MAX_ATTEMPTS, maxAttempts) : maxAttempts,
    now,
    true,
  );

  if (proxyTrusted()) return perClient;

  sweep(untrustedTotals, now);
  // A caller already denied by its own bucket must not also spend the shared backstop.
  if (!perClient.allowed) return perClient;
  return consume(untrustedTotals, endpoint, UNTRUSTED_TOTAL_ATTEMPTS, now, false);
}

// --- Login ------------------------------------------------------------------
//
// Checked before the account is looked up and counted for unknown addresses
// exactly as for known ones, so the lock says only what the caller already
// knows — how often they failed against that address — never whether it exists.
// The client key, the pooled fallback and the untrusted backstop are the ones
// `checkAuthRateLimit` uses; they just count failures here.

function accountKey(email: string): string {
  return createHash('sha256').update(email).digest('base64url');
}

/**
 * Which lock refused a sign-in, so the form can say which (ADR 0040):
 * `address` is the per-address lock, which answers the same for an address
 * with no account; `client` is the per-client ceiling or the untrusted backstop.
 */
export type LoginLock = 'address' | 'client';

/**
 * Whether a sign-in for `email` (already normalised) may be tried at all. An
 * allowed attempt is counted here, as a failure, before the password is checked:
 * the check takes a bcrypt round, and a count written only afterwards would let
 * any number of requests sent together all pass before the first one is recorded.
 * `loginSucceeded` and `loginUnjudged` take the count back.
 */
export function checkLoginRateLimit(request: Request, email: string): { allowed: boolean; retryAfter: number; lock?: LoginLock } {
  const now = Date.now();
  sweep(clients, now);
  sweep(accounts, now);

  const client = clientId(request);
  const perClient = verdict(clients, `login:${client}`, client === POOLED ? POOLED_MAX_ATTEMPTS : LOGIN_MAX_CLIENT_FAILURES, now);
  if (!perClient.allowed) return { ...perClient, lock: 'client' };
  const perAccount = verdict(accounts, accountKey(email), LOGIN_MAX_FAILURES, now);
  if (!perAccount.allowed) return { ...perAccount, lock: 'address' };

  if (!proxyTrusted()) {
    sweep(untrustedTotals, now);
    const total = verdict(untrustedTotals, 'login', UNTRUSTED_TOTAL_ATTEMPTS, now);
    if (!total.allowed) return { ...total, lock: 'client' };
    record(untrustedTotals, 'login', now, false);
  }
  record(clients, `login:${client}`, now, true);
  record(accounts, accountKey(email), now, true);
  return perAccount;
}

function refund(table: Map<string, Entry>, key: string): void {
  const entry = table.get(key);
  if (entry && entry.count > 0) entry.count -= 1;
}

/** An attempt that ended without a verdict on the password (the service failed): not a failure. */
export function loginUnjudged(request: Request, email: string): void {
  refund(clients, `login:${clientId(request)}`);
  refund(accounts, accountKey(email));
  if (!proxyTrusted()) refund(untrustedTotals, 'login');
}

/** A correct password clears the address: the failures before it were typos, not a guess that landed. */
export function loginSucceeded(request: Request, email: string): void {
  loginUnjudged(request, email);
  clearLoginLock(email);
}

/**
 * A completed password reset clears the address too (ADR 0040): the reset link
 * proved the mailbox, and the old password the guesses were aimed at is gone.
 * Only the address — the per-client ceiling stays, it is not about this account.
 */
export function clearLoginLock(email: string): void {
  accounts.delete(accountKey(email.trim().toLowerCase()));
}

/** The operations API's limit, keyed on the token id `apiAccess` resolved; same window and store shape as above. */
export function checkTokenRateLimit(tokenId: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  sweep(tokens, now);
  return consume(tokens, tokenId, TOKEN_MAX_REQUESTS, now, true);
}

// --- Kiosk PIN lockout ------------------------------------------------------
//
// A kiosk PIN has four to six digits, so what protects it is not entropy but
// the lock: five wrong PINs and the key is refused for five minutes. Failures
// are counted rather than attempts — the tablet is used by a whole team and a
// correct PIN must never be turned away because colleagues were quick before.
// Keyed per device AND per employee by the caller: the device key stops one
// tablet walking the PIN space, the employee key stops the same person being
// guessed from several devices.
const PIN_MAX_FAILURES = 5;
const PIN_LOCK_MS = 5 * 60 * 1000;
// Bounded like `clients`: employee ids are not attacker-chosen, device ids come
// from a cookie the server issued, so this only ever holds real keys.
const pinFailures = new Map<string, Entry>();

// Entries are re-extended on the fifth failure, so insertion order is not
// expiry order here and the sweep has to look at every entry. It runs only
// when the table is full, which real keys never make it.
function sweepPin(now: number): void {
  for (const [key, entry] of pinFailures) {
    if (entry.expiresAt <= now) pinFailures.delete(key);
  }
  if (pinFailures.size >= MAX_KEYS) pinFailures.clear();
}

/** True while any of the keys is locked out. */
export function pinLocked(keys: string[], now = Date.now()): boolean {
  return keys.some((key) => {
    const entry = pinFailures.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= now) { pinFailures.delete(key); return false; }
    return entry.count >= PIN_MAX_FAILURES;
  });
}

/** One wrong PIN against every key; the fifth in five minutes locks the key for five more. */
export function pinFailed(keys: string[], now = Date.now()): void {
  if (pinFailures.size >= MAX_KEYS) sweepPin(now);
  for (const key of keys) {
    const entry = pinFailures.get(key);
    if (!entry || entry.expiresAt <= now) {
      pinFailures.set(key, { count: 1, expiresAt: now + PIN_LOCK_MS });
      continue;
    }
    entry.count += 1;
    // The lock runs from the failure that triggered it, not from the first one.
    if (entry.count >= PIN_MAX_FAILURES) entry.expiresAt = now + PIN_LOCK_MS;
  }
}

/** A correct PIN clears the count: the failures before it were typos, not an attack that succeeded. */
export function pinSucceeded(keys: string[]): void {
  for (const key of keys) pinFailures.delete(key);
}

// Ask Staatus: per signed-in user, because every turn is a paid model
// call made on the tenant's behalf. Same window; enough for a working session.
const ASSISTANT_MAX_TURNS = 60;
const assistant = new Map<string, Entry>();

/** The assistant's limit, keyed on the user id the session resolved to. */
export function checkAssistantRateLimit(userId: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  sweep(assistant, now);
  return consume(assistant, userId, ASSISTANT_MAX_TURNS, now, true);
}
