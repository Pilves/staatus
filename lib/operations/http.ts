import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { apiAccess, type TenantStaffAccess } from '@/lib/auth/tenant-access';
import { isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { checkTokenRateLimit } from '@/lib/auth/rate-limit';
import { errorStatus } from '@/lib/http/owner';
import { logApiCall } from '@/lib/logging';
import { hasScope, operations, operationAvailable, type Operation, type OperationContext } from './catalog';
import { matchRoute } from './routes';

/**
 * The one HTTP handler behind every `/api/v1/**` route. Authority
 * first, then the per-token rate limit, then the route, the scope, the input
 * and the operation — and one log record per call whatever the outcome.
 *
 * Errors are always `{ error: { code, message } }`. The codes are the module
 * operations' own (`docs/api/v1.md` lists them), so an agent and a screen
 * are refused in the same words.
 *
 * `authorizeCall` and `runOperation` are the two halves the MCP endpoint
 * (`lib/operations/mcp.ts`) reuses, so a tool call and a REST call
 * pass exactly the same checks.
 */

// Codes the catalog and this layer add to `lib/http/owner.ts`'s table.
const statuses: Record<string, number> = {
  unknown_operation: 404,
  insufficient_scope: 403,
  invalid_origin: 403,
  rate_limited: 429,
  attendance_disabled: 403,
  period_not_found: 404,
  generation_in_progress: 409,
  assignee_not_eligible: 409,
  assignee_left: 409,
  project_archived: 409,
  service_unavailable: 503,
};

const messages: Record<string, string> = {
  unauthorized: 'A valid bearer token or session is required.',
  forbidden: 'The caller may not perform this operation.',
  not_found: 'No such record on this host.',
  unknown_operation: 'No operation answers this method and path.',
  insufficient_scope: 'The token does not hold the scope this operation needs.',
  invalid_origin: 'A session caller must send a same-origin request.',
  invalid_request: 'The input does not match the operation schema.',
  rate_limited: 'The token has made too many requests; wait and retry.',
  attendance_disabled: 'The attendance module is not enabled for this business.',
  subscription_required: 'The module this operation belongs to is not enabled for this business.',
  module_disabled: 'This module is unavailable on this deployment.',
  service_unavailable: 'The operation could not be completed; try again.',
};

export type Failure = { code: string; extra?: Record<string, unknown>; headers?: Record<string, string> };

/** The uniform error body every operations surface answers with. */
export function failureBody(failure: Failure): { error: { code: string; message: string } & Record<string, unknown> } {
  const { code, extra } = failure;
  return { error: { code, message: messages[code] ?? code.replaceAll('_', ' '), ...extra } };
}

/** The HTTP status for one failure code. */
export function failureStatus(code: string): number {
  return statuses[code] ?? errorStatus(code);
}

function respond(failure: Failure | null, body: unknown): NextResponse {
  const headers = { 'Cache-Control': 'no-store', ...failure?.headers };
  if (!failure) return NextResponse.json(body, { headers });
  return NextResponse.json(failureBody(failure), { status: failureStatus(failure.code), headers });
}

/**
 * Who is calling, and whether they may call at all right now: the bearer
 * token or session `apiAccess` resolves, the same-origin rule for a session
 * caller, and the per-token rate limit for a bearer caller.
 */
export async function authorizeCall(request: NextRequest): Promise<{ failure: Failure } | { access: TenantStaffAccess }> {
  const access = await apiAccess(request);
  if ('error' in access) return { failure: { code: access.error } };
  const tokenId = access.tokenId ?? null;

  // A session caller is a browser, so the CSRF rule every owner route keeps
  // applies; a bearer caller cannot be forged by a cross-site page.
  if (tokenId === null && !isSameOrigin(request)) return { failure: { code: 'invalid_origin' } };
  if (tokenId !== null) {
    const limit = checkTokenRateLimit(tokenId);
    if (!limit.allowed) return { failure: { code: 'rate_limited', headers: { 'Retry-After': String(limit.retryAfter) } } };
  }
  return { access };
}

/**
 * Runs one catalog operation for an authorised caller: the scope check, the
 * input schema, the handler, and the output schema. The output schema is the
 * wire contract every surface publishes; drift fails loudly here rather than
 * in a client.
 */
export async function runOperation(
  ctx: OperationContext,
  operation: Operation,
  payload: unknown,
): Promise<{ failure: Failure } | { output: Record<string, unknown> }> {
  if (!operationAvailable(operation)) return { failure: { code: 'unknown_operation' } };
  return runChecked(ctx, operation, ctx.access.scopes, payload);
}

/** What `runChecked` needs of an operation, staff or employee. */
type Checked<C> = {
  scope: string;
  input: z.ZodTypeAny;
  output: z.ZodTypeAny;
  run(ctx: C, input: never): Promise<unknown>;
};

/**
 * The scope check, the input schema, the handler and the output schema,
 * shared by every operations surface. `scopes` undefined is a session, which
 * holds every scope.
 */
export async function runChecked<C>(
  ctx: C,
  operation: Checked<C>,
  scopes: readonly string[] | undefined,
  payload: unknown,
): Promise<{ failure: Failure } | { output: Record<string, unknown> }> {
  if (scopes !== undefined && !scopes.includes(operation.scope)) return { failure: { code: 'insufficient_scope', extra: { scope: operation.scope } } };
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { failure: { code: 'invalid_request' } };
  const parsed = operation.input.safeParse(payload);
  if (!parsed.success) {
    // A field and what is wrong with it, never the value; an unknown key's name is the caller's input too.
    const issues = parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.code === 'unrecognized_keys' ? 'Unrecognized key' : issue.message }));
    return { failure: { code: 'invalid_request', extra: { issues } } };
  }

  const result = await operation.run(ctx, parsed.data as never);
  if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
    // A refusal may carry detail beyond the code — `roles.remove`'s `counts` —
    // which travels as `extra` and `failureBody` spreads into the error object.
    const { error, ...extra } = result as { error: string } & Record<string, unknown>;
    return { failure: { code: error, extra: Object.keys(extra).length > 0 ? extra : undefined } };
  }
  return { output: operation.output.parse(result) as Record<string, unknown> };
}

/** Runs the operation the method and path name; the answer is either its output or one `Failure`. */
async function dispatch(request: NextRequest, segments: string[], log: { tokenId: string | null }): Promise<{ failure: Failure } | { output: unknown }> {
  const authorized = await authorizeCall(request);
  if ('failure' in authorized) return authorized;
  const { access } = authorized;
  log.tokenId = access.tokenId ?? null;

  const matched = matchRoute(request.method, segments);
  if (!matched) return { failure: { code: 'unknown_operation' } };
  const operation = operations[matched.route.operation];
  if (!operationAvailable(operation)) return { failure: { code: 'unknown_operation' } };
  if (!hasScope(access, operation.scope)) return { failure: { code: 'insufficient_scope', extra: { scope: operation.scope } } };

  let payload: unknown = {};
  if (request.method === 'GET') {
    payload = Object.fromEntries(request.nextUrl.searchParams);
  } else if (request.headers.get('content-type')) {
    const body = await readAuthJson(request, matched.route.maxBytes);
    if ('error' in body) return { failure: { code: 'invalid_request' } };
    payload = body.data;
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { failure: { code: 'invalid_request' } };
  return runOperation({ access, request }, operation, { ...payload, ...matched.params });
}

export async function serveOperation(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const log = { tokenId: null as string | null };
  const name = matchRoute(request.method, segments)?.route.operation ?? 'unknown';
  let outcome = 'service_unavailable';
  try {
    const answer = await dispatch(request, segments, log);
    if ('failure' in answer) {
      outcome = answer.failure.code;
      return respond(answer.failure, null);
    }
    outcome = 'ok';
    return respond(null, answer.output);
  } catch {
    return respond({ code: 'service_unavailable' }, null);
  } finally {
    logApiCall(log.tokenId, name, outcome);
  }
}
