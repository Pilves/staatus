export function isValidNewPassword(password: string): boolean {
  return Array.from(password).length >= 12 && new TextEncoder().encode(password).byteLength <= 72;
}

export function resetTokenFromFragment(fragment: string): string | null {
  if (!fragment.startsWith('#')) return null;
  const tokens = new URLSearchParams(fragment.slice(1)).getAll('token');
  const token = tokens[0];
  return tokens.length === 1 && token.length === 43 && /^[A-Za-z0-9_-]+$/.test(token) ? token : null;
}

/**
 * What the sign-in form says for a 429 from `/api/auth/login` (ADR 0040): the
 * address lock with its minutes and a way out through a reset, the per-client
 * ceiling with its minutes, or the generic line for anything else.
 */
export function loginRefusal(body: unknown): { key: 'loginLocked' | 'loginClientLimited'; minutes: number } | { key: 'rateLimited' } {
  const { lock, retryAfter } = (body ?? {}) as { lock?: unknown; retryAfter?: unknown };
  if (lock !== 'address' && lock !== 'client') return { key: 'rateLimited' };
  const minutes = typeof retryAfter === 'number' && Number.isFinite(retryAfter) ? Math.max(1, Math.ceil(retryAfter / 60)) : 15;
  return { key: lock === 'address' ? 'loginLocked' : 'loginClientLimited', minutes };
}
