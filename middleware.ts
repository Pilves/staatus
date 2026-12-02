import { NextResponse, type NextRequest } from 'next/server';
import { isIndexedDeployment, publicPage } from './lib/site';
import { moduleAvailable } from './lib/modules/availability';
import { ATTACHMENT_CSP, ATTACHMENT_PATH } from './modules/tasks/attachment-limits';
import { parseHost } from './lib/tenant/host';

/**
 * Edge runtime. Parses the request host into a tenant classification and
 * forwards it as a header for the Node layer to consume.
 *
 * It deliberately does NOT query the database — the Edge runtime has no
 * `pg`/`net`/`tls`, and a per-request DB round-trip on the hot path would be
 * the wrong shape regardless. The subdomain → business_id lookup happens in
 * `lib/tenant/resolver.ts` (Node), called from RSC layouts and route handlers.
 */
export const config = {
  // Skip static assets and Next internals — no tenant resolution needed.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

export function middleware(request: NextRequest) {
  // Hide both pages and APIs before any route-specific authentication or parsing.
  let pathname = request.nextUrl.pathname;
  try { pathname = decodeURIComponent(pathname); } catch { /* malformed paths are handled by Next */ }
  if (!moduleAvailable('tasks') && /^\/(?:api\/)?(?:owner|employee)\/tasks(?:\/|$)/.test(pathname)) {
    return new NextResponse('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const info = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  const subdomain = info.kind === 'tenant' ? info.subdomain : '';

  // Per-request nonce for inline scripts. RSC layouts read x-nonce and set it
  // on <script> / <style> tags. `strict-dynamic` propagates trust to scripts
  // loaded by a nonced script so no hash list is needed. `worker-src 'self'`
  // admits the service worker (public/sw.js), which carries no nonce and would
  // otherwise fall back to script-src.
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  // `base-uri` and `object-src` are not covered by `script-src`: an injected <base>
  // would re-point every relative, nonced script src, and plugins bypass it.
  const csp = `script-src 'nonce-${nonce}' 'strict-dynamic'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;

  const headers = new Headers(request.headers);
  headers.set('x-tenant-kind', info.kind);
  headers.set('x-tenant-subdomain', subdomain);
  headers.set('x-nonce', nonce);
  // Layouts cannot see the route they wrap; the employee layout reads this to
  // leave its own welcome page alone.
  headers.set('x-pathname', request.nextUrl.pathname);

  // The apex host has no tenant. Its root serves the public landing page from
  // `app/(marketing)/landing`, and `/promo` serves the promo, both outside the
  // tenant-gated `(platform)` group. Every other apex path still falls through
  // to the 404 gate.
  // `/promo` needs no rewrite: it is an ordinary apex route under
  // `app/(marketing)/promo`, and the page reads the x-tenant-kind header set
  // above to gate itself to the apex host.
  // A public apex page takes its language from the path: Estonian at `/…`,
  // English at `/en/…` (real routes under `app/(marketing)/en`, not rewrites).
  // `x-locale` is always overwritten, so a client cannot pick the language of
  // any other page. `/landing`, which `/` is rewritten to, is the Estonian root
  // as well, so the language holds if the rewritten request passes here again.
  pathname = request.nextUrl.pathname;
  const page = info.kind === 'apex' ? publicPage(pathname === '/landing' ? '/' : pathname) : null;
  headers.delete('x-locale');
  if (page) headers.set('x-locale', page.locale);
  let response = NextResponse.next({ request: { headers } });
  if (info.kind === 'apex' && pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = '/landing';
    response = NextResponse.rewrite(url, { request: { headers } });
  }
  // A served task attachment gets its own, stricter policy: Next keeps this
  // header over one the route sets, so the route's would never arrive.
  response.headers.set('Content-Security-Policy', ATTACHMENT_PATH.test(pathname) ? ATTACHMENT_CSP : csp);
  // Only the production apex belongs in search results: workspaces, the admin
  // host and the whole dev deployment (its demo tenant is public) do not.
  if (info.kind !== 'apex' || !isIndexedDeployment()) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}
