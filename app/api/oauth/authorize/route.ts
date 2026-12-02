import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { authJson, isSameOrigin, sessionCookieName } from '@/lib/auth/http';
import { employeeAccess, hostBusinessId } from '@/lib/auth/employee-access';
import { checkAuthorizeRequest, issueAuthorizationCode, oauthUrls, redirectWith } from '@/lib/auth/oauth';
import { logAdminFailure } from '@/lib/logging';

const seeOther = (location: string) => NextResponse.redirect(location, { status: 303, headers: { 'Cache-Control': 'no-store' } });

/**
 * The consent decision from `/oauth/authorize`. A same-origin form post under
 * the employee's own session; the request is checked again in full, so the
 * hidden fields of the page are no authority. Approval sends a single-use
 * code to the registered redirect URI, with `iss` (RFC 9207); a refusal sends
 * `access_denied`.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const businessId = await hostBusinessId(request);
    if (!businessId) return authJson({ error: 'not_found' }, 404);
    const form = await request.formData();
    const field = (name: string) => { const value = form.get(name); return typeof value === 'string' ? value : undefined; };
    const host = request.headers.get('host') ?? '';
    const checked = await checkAuthorizeRequest(businessId, host, {
      client_id: field('client_id'), redirect_uri: field('redirect_uri'), response_type: field('response_type'),
      code_challenge: field('code_challenge'), code_challenge_method: field('code_challenge_method'),
      state: field('state'), scope: field('scope'), resource: field('resource'),
    });
    if ('refusal' in checked) {
      if (checked.redirect === false) return authJson({ error: checked.refusal.error }, 400);
      return seeOther(redirectWith(checked.redirect, { error: checked.refusal.error, state: checked.state }));
    }
    const { request: authorize } = checked;
    const iss = oauthUrls(host).issuer;
    if (field('decision') !== 'allow') {
      return seeOther(redirectWith(authorize.redirectUri, { error: 'access_denied', state: authorize.state, iss }));
    }
    const person = await employeeAccess(request);
    if ('error' in person) return authJson({ error: person.error }, person.error === 'unauthorized' ? 401 : 403);
    const token = request.cookies.get(sessionCookieName())?.value;
    const code = token && await issueAuthorizationCode({ businessId, userId: person.userId }, authorize, token);
    if (!code) return authJson({ error: 'unauthorized' }, 401);
    return seeOther(redirectWith(authorize.redirectUri, { code, state: authorize.state, iss }));
  } catch {
    logAdminFailure('oauthAuthorize');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
