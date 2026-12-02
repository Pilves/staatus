import type { NextRequest } from 'next/server';
import { serveOperation } from '@/lib/operations/http';

/**
 * The versioned operations API (`docs/api/v1.md`). Every path under
 * `/api/v1` lands here; `lib/operations/routes.ts` says which catalog
 * operation a method and path mean, and `lib/operations/http.ts` runs it.
 * This is the only place that calls the bearer-capable `apiAccess`: the
 * owner and employee routes stay cookie-only.
 */
type Params = { params: Promise<{ op: string[] }> };

export async function GET(request: NextRequest, { params }: Params) {
  return serveOperation(request, (await params).op);
}

export async function POST(request: NextRequest, { params }: Params) {
  return serveOperation(request, (await params).op);
}
