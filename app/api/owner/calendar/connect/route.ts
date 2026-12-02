import { NextResponse, type NextRequest } from 'next/server';
import { authJson, isSameOrigin, sessionCookieName } from '@/lib/auth/http';
import { hostLabel } from '@/lib/auth/google';
import { ownerAccess } from '@/modules/scheduling/server/access';
import { calendarOAuthConfig, calendarReturn, startCalendar } from '@/lib/calendar/oauth';
import { apiError } from '@/lib/http/owner';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await ownerAccess(request);
    if ('error' in access) return apiError(access.error);
    const config = calendarOAuthConfig();
    if (!config) return authJson({ error: 'calendar_not_configured' }, 503);
    const label = hostLabel(request.headers.get('host'), config.rootDomain);
    if (!label || label === 'admin') return authJson({ error: 'not_found' }, 404);
    // The page the owner started from rides in the signed attempt cookie, never in the OAuth round trip.
    const from = (await request.formData().catch(() => null))?.get('from');
    // On a tenant host the locale cookie is the UI language (i18n/request.ts).
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const start = startCalendar(config, label, access, request.cookies.get(sessionCookieName())?.value ?? '', calendarReturn(from), locale);
    const response = new NextResponse(null, { status: 303, headers: { Location: start.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
    response.cookies.set(process.env.NODE_ENV === 'production' ? '__Host-olek_calendar' : 'olek_calendar', start.cookie,
      { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 600 });
    return response;
  } catch { return authJson({ error: 'service_unavailable' }, 503); }
}
