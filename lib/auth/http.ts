import { NextResponse } from 'next/server';

export function authJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  /**
   * Browsers send no `Origin` on a same-origin GET/HEAD, so demanding one 403s
   * every read the app makes of itself. CSRF is about state changes: a
   * cross-site `fetch` GET does send `Origin` and is still rejected below,
   * and an `<img>`/`<script>` GET cannot read a JSON response.
   */
  if (!origin) return request.method === 'GET' || request.method === 'HEAD';
  if (!host) return false;

  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'https:' || (process.env.NODE_ENV !== 'production' && url.protocol === 'http:')) &&
      url.origin === origin &&
      url.host === host.toLowerCase()
    );
  } catch {
    return false;
  }
}

export async function readAuthJson(request: Request, maxBytes = 4096): Promise<{ data: unknown } | { error: NextResponse }> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return { error: authJson({ error: 'unsupported_media_type' }, 415) };
  }
  if (Number(request.headers.get('content-length')) > maxBytes) {
    return { error: authJson({ error: 'body_too_large' }, 413) };
  }
  const reader = request.body?.getReader();
  if (!reader) return { error: authJson({ error: 'invalid_json' }, 400) };

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // Enforce the limit while reading, including requests without Content-Length.
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        return { error: authJson({ error: 'body_too_large' }, 413) };
      }
      chunks.push(value);
    }
    const body = Buffer.concat(chunks);
    return { data: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) };
  } catch {
    return { error: authJson({ error: 'invalid_json' }, 400) };
  } finally {
    reader.releaseLock();
  }
}

export function sessionCookieName(): string {
  return process.env.NODE_ENV === 'production' ? '__Host-olek_session' : 'olek_session';
}

export function setSessionCookie(response: NextResponse, token: string, expiresAt: Date): void {
  response.cookies.set(sessionCookieName(), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

/**
 * The kiosk device cookie, named like the session cookie: `__Host-` in
 * production binds it to this exact host over HTTPS, so a device enrolled on
 * one tenant can never present its token to another.
 */
export function kioskCookieName(): string {
  return process.env.NODE_ENV === 'production' ? '__Host-olek_kiosk' : 'olek_kiosk';
}

/** A year: a tablet at the door is not asked to re-enrol; revocation is the way out. */
export const KIOSK_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

export function setKioskCookie(response: NextResponse, token: string): void {
  response.cookies.set(kioskCookieName(), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: KIOSK_COOKIE_MAX_AGE_S,
  });
}
