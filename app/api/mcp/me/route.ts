import type { NextRequest } from 'next/server';
import { serveEmployeeMcp } from '@/lib/operations/employee-mcp';

/**
 * The employee MCP endpoint (`docs/api/mcp-employee.md`): a person's own AI
 * app acting as them, stateless Streamable HTTP on the tenant host,
 * authenticated by an agent token. GET and DELETE answer 405, as on `/api/mcp`.
 */
export async function POST(request: NextRequest) {
  return serveEmployeeMcp(request);
}

export async function GET(request: NextRequest) {
  return serveEmployeeMcp(request);
}

export async function DELETE(request: NextRequest) {
  return serveEmployeeMcp(request);
}
