import type { NextRequest } from 'next/server';
import { serveMcp } from '@/lib/operations/mcp';

/**
 * The MCP endpoint (`docs/api/mcp.md`): Model Context Protocol over
 * Streamable HTTP, stateless, on the tenant host, authenticated by the same
 * bearer token as `/api/v1`. Only POST carries JSON-RPC; a stateless server
 * has no SSE stream to open (GET) and no session to end (DELETE), so both
 * answer 405.
 */
export async function POST(request: NextRequest) {
  return serveMcp(request);
}

export async function GET(request: NextRequest) {
  return serveMcp(request);
}

export async function DELETE(request: NextRequest) {
  return serveMcp(request);
}
