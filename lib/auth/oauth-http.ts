import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { hostBusinessId } from './employee-access';

// The OAuth endpoints a client calls itself (metadata, registration, token)
// carry no cookie and answer any origin: a browser-based MCP client must be
// able to read them, and none of them acts on a session (RFC 8414 §3, RFC 7591).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
};

export function oauthJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...CORS } });
}

export const oauthPreflight = () => new NextResponse(null, { status: 204, headers: CORS });

/** The tenant and its host, or the 404 every OAuth endpoint answers off a tenant host. */
export async function oauthTenant(request: NextRequest): Promise<{ businessId: string; host: string } | { response: NextResponse }> {
  const businessId = await hostBusinessId(request);
  const host = request.headers.get('host');
  if (!businessId || !host) return { response: oauthJson({ error: 'not_found' }, 404) };
  return { businessId, host };
}
