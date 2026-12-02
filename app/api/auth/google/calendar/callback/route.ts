import { NextResponse, type NextRequest } from 'next/server';
import { authJson, sessionCookieName } from '@/lib/auth/http';
import { hashToken } from '@/lib/auth/session';
import { hostLabel, hostOrigin, readIdentity, readState } from '@/lib/auth/google';
import { resolveBusinessId } from '@/lib/tenant/resolver';
import { ownerAccess } from '@/modules/scheduling/server/access';
import { CALENDAR_CALLBACK, CALENDAR_SCOPES, calendarOAuthConfig, calendarResultPath, calendarStateConfig, calendarTokenRequest, readAttempt, type CalendarAttempt } from '@/lib/calendar/oauth';
import { connectCalendar } from '@/modules/scheduling/server/calendar/connection';

function redirect(location: string, clear = true) {
  const response = new NextResponse(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  if (clear) response.cookies.set(process.env.NODE_ENV === 'production' ? '__Host-olek_calendar' : 'olek_calendar', '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
export async function GET(request: NextRequest) {
  const config = calendarOAuthConfig();
  if (!config) return authJson({ error: 'calendar_not_configured' }, 503);
  let attempt: CalendarAttempt | null = null;
  const result = (outcome: Parameters<typeof calendarResultPath>[1]) => redirect(calendarResultPath(attempt?.returnTo ?? '/owner/setup', outcome));
  try {
    const params = request.nextUrl.searchParams;
    const state = readState(calendarStateConfig(config), params.get('state'));
    if (!state || state.label === 'admin') return authJson({ error: 'invalid_state' }, 400);
    const host = hostLabel(request.headers.get('host'), config.rootDomain);
    if (host === 'admin') {
      if (hostLabel(`${state.label}.${config.rootDomain}`, config.rootDomain) !== state.label || !await resolveBusinessId(state.label)) return authJson({ error: 'not_found' }, 404);
      const target = new URL(CALENDAR_CALLBACK, hostOrigin(state.label, config.rootDomain));
      for (const key of ['code', 'state', 'error']) { const value = params.get(key); if (value) target.searchParams.set(key, value); }
      return redirect(target.toString(), false);
    }
    if (host !== state.label) return authJson({ error: 'invalid_state' }, 400);
    attempt = readAttempt(config, request.cookies.get(process.env.NODE_ENV === 'production' ? '__Host-olek_calendar' : 'olek_calendar')?.value);
    const access = await ownerAccess(request);
    if (!attempt || 'error' in access || attempt.state !== params.get('state') || attempt.businessId !== access.businessId || attempt.userId !== access.userId || attempt.sessionHash !== hashToken(request.cookies.get(sessionCookieName())?.value ?? '')) return result('failed');
    const code = params.get('code');
    if (!code || code.length > 2048 || params.has('error')) return result('failed');
    const token = await calendarTokenRequest(config, { code, grant_type: 'authorization_code', code_verifier: attempt.codeVerifier, redirect_uri: config.redirectUri });
    const identity = readIdentity(token.id_token ?? '', attempt.nonce, config);
    const granted = new Set((token.scope ?? '').split(' '));
    if ('error' in identity || !CALENDAR_SCOPES.filter((s) => s.startsWith('https:')).every((s) => granted.has(s))) return result('failed');
    await connectCalendar(access, identity.identity, token.refresh_token);
    return result('connected');
  } catch (error) {
    return result(error instanceof Error && error.message === 'calendar_different_account' ? 'differentAccount' : 'failed');
  }
}
