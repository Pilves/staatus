import type { NextRequest } from 'next/server';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';
import { logApiCall } from '@/lib/logging';
import { catalog, operations, operationAvailable, type Operation, type OperationContext } from './catalog';
import { authorizeCall, failureBody, failureStatus, runOperation, type Failure } from './http';

/**
 * The MCP face of the operation catalog (`docs/api/mcp.md`): every
 * catalog operation is one tool named after it, and the schedule periods are
 * resources under `olek://periods`. The server is stateless — one `McpServer`
 * and one transport per HTTP request, no session id, no SSE stream — so a
 * request carries everything: the bearer token WP1 issues, resolved by
 * `apiAccess` before the transport ever sees the body. A tool call passes the
 * same scope check, input schema, handler and output schema as a REST call
 * (`runOperation`), and writes one log record carrying the token id.
 */

export const PERIODS_URI = 'olek://periods';
export const PERIOD_URI_TEMPLATE = 'olek://periods/{periodId}';
const JSON_TYPE = 'application/json';

const toolError = (failure: Failure): CallToolResult => {
  const body = failureBody(failure);
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
};

/** A resource cannot answer with `isError`; the failure travels as the JSON-RPC error's `data`. */
function resourceError(failure: Failure): never {
  const body = failureBody(failure);
  const code = failureStatus(failure.code) === 404 ? -32002 : failure.code === 'invalid_request' ? ErrorCode.InvalidParams : ErrorCode.InvalidRequest;
  throw new McpError(code, body.error.message, body);
}

type Answer = { failure: Failure } | { output: Record<string, unknown> };

/** Runs one operation and logs it exactly as the REST route does; shared with `/api/mcp/me`. */
export async function logged(tokenId: string | null, name: string, run: () => Promise<Answer>): Promise<Answer> {
  let outcome = 'service_unavailable';
  try {
    const answer = await run();
    outcome = 'failure' in answer ? answer.failure.code : 'ok';
    return answer;
  } catch {
    return { failure: { code: 'service_unavailable' } };
  } finally {
    logApiCall(tokenId, name, outcome);
  }
}

const call = (ctx: OperationContext, operation: Operation, input: unknown) =>
  logged(ctx.access.tokenId ?? null, operation.name, () => runOperation(ctx, operation, input));

/** A tool call's answer: its output, or the uniform error body as a tool error. */
export const toolAnswer = (answer: Answer): CallToolResult => ('failure' in answer ? toolError(answer.failure) : toolResult(answer.output));

function toolResult(output: Record<string, unknown>): CallToolResult {
  const content: CallToolResult['content'] = [];
  // A write's rule warnings are the same list the shift panel shows; a model
  // reads them before it reads the JSON.
  if (Array.isArray(output.warnings) && output.warnings.length > 0) {
    content.push({ type: 'text', text: `Rule warnings: ${output.warnings.join(', ')}` });
  }
  content.push({ type: 'text', text: JSON.stringify(output) });
  return { content, structuredContent: output };
}

const jsonResource = (uri: string, data: unknown) => ({ contents: [{ uri, mimeType: JSON_TYPE, text: JSON.stringify(data) }] });

type ToolOperation = { name: string; description: string; kind: 'read' | 'write'; destructive?: true; input: z.ZodTypeAny; output: z.ZodTypeAny };

/**
 * Lists each operation as a tool, and answers every tool call through
 * `answer` with the arguments as sent. The SDK's own call handler would check
 * them against the input schema first and refuse a malformed one in its own
 * words, unlogged; here `runChecked` checks them, so the refusal is
 * `invalid_request` with `issues` and logged like every other. A name that is
 * not listed is `unknown_operation`. Shared with `/api/mcp/me`.
 */
export function registerOperationTools<O extends ToolOperation>(server: McpServer, operations: readonly O[], answer: (operation: O, args: unknown) => Promise<CallToolResult>): void {
  const byName = new Map<string, O>();
  for (const operation of operations) {
    byName.set(operation.name, operation);
    server.registerTool(operation.name, {
      description: operation.description,
      inputSchema: operation.input,
      outputSchema: operation.output,
      annotations: { readOnlyHint: operation.kind === 'read', destructiveHint: operation.destructive === true, idempotentHint: operation.kind === 'read' },
    }, (args: unknown) => answer(operation, args));
  }
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const operation = byName.get(request.params.name);
    return operation ? answer(operation, request.params.arguments ?? {}) : toolError({ code: 'unknown_operation' });
  });
}

/** One server for one authorised caller; nothing on it outlives the request. */
export function createMcpServer(ctx: OperationContext): McpServer {
  const server = new McpServer({ name: 'staatus', version: '1' });

  registerOperationTools(server, catalog.filter(operationAvailable), async (operation, args) => toolAnswer(await call(ctx, operation, args)));

  const listPeriods = async () => {
    const answer = await call(ctx, operations['periods.list'], {});
    if ('failure' in answer) resourceError(answer.failure);
    return answer.output as { periods: { id: string; startDate: string; endDate: string; status: string }[] };
  };

  server.registerResource('periods', PERIODS_URI, {
    title: 'Schedule periods',
    description: 'The schedule periods the caller may see, newest first, with their status and version.',
    mimeType: JSON_TYPE,
  }, async (uri) => jsonResource(uri.href, await listPeriods()));

  server.registerResource('period', new ResourceTemplate(PERIOD_URI_TEMPLATE, {
    list: async () => ({
      resources: (await listPeriods()).periods.map((period) => ({
        uri: `${PERIODS_URI}/${period.id}`,
        name: `${period.startDate} – ${period.endDate} (${period.status})`,
        mimeType: JSON_TYPE,
      })),
    }),
  }), {
    title: 'Schedule period',
    description: 'One period with every shift, who is assigned, which shifts are open and why.',
    mimeType: JSON_TYPE,
  }, async (uri, { periodId }) => {
    const answer = await call(ctx, operations['periods.get'], { periodId });
    if ('failure' in answer) resourceError(answer.failure);
    return jsonResource(uri.href, answer.output);
  });

  return server;
}

export function refuse(failure: Failure): Response {
  const status = failureStatus(failure.code);
  const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'Content-Type': JSON_TYPE, ...failure.headers };
  if (status === 401) headers['WWW-Authenticate'] ??= 'Bearer realm="staatus"';
  return new Response(JSON.stringify(failureBody(failure)), { status, headers });
}

/**
 * `POST /api/mcp`. Only a bearer token authenticates here: an MCP client is
 * never a browser, so the session fallback `apiAccess` keeps for `/api/v1` is
 * not offered, and a request without an `Authorization` header is 401 with
 * the `WWW-Authenticate` challenge before anything is parsed.
 */
export async function serveMcp(request: NextRequest): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } });
  }
  if (!request.headers.get('authorization')) return refuse({ code: 'unauthorized' });
  const authorized = await authorizeCall(request);
  if ('failure' in authorized) return refuse(authorized.failure);

  return serveStateless(request, createMcpServer({ access: authorized.access, request }));
}

/** One stateless Streamable HTTP exchange: JSON answers, no session, nothing kept after it. */
export async function serveStateless(request: NextRequest, server: McpServer): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } finally {
    await transport.close();
  }
}
