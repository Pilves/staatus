import type { NextRequest } from 'next/server';
import { runTurn, type TurnResult } from '@/lib/assistant/agent';
import { assistantEnabled, assistantModel, providerParams } from '@/lib/assistant/config';
import { callerFacts } from '@/lib/assistant/context';
import { proposalBreaks } from '@/lib/assistant/breaks';
import { proposalLabels } from '@/lib/assistant/labels';
import { systemPrompt } from '@/lib/assistant/prompt';
import { turnBody } from '@/lib/assistant/transcript';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { checkAssistantRateLimit } from '@/lib/auth/rate-limit';
import { tenantStaffAccess } from '@/lib/auth/tenant-access';
import { apiError } from '@/lib/http/owner';
import { logAssistant } from '@/lib/logging';

/**
 * One turn of Ask Staatus (ADR 0030): the client sends the whole
 * transcript, the loop runs under the caller's own session, and the answer
 * carries the transcript to keep, the text, what ran and at most one
 * proposal. Nothing is stored. It streams: a `doing` and a `ran`
 * frame around every read, the answer's `text` as it arrives, and a final
 * `done` whose data is the whole result — the only thing the client keeps.
 *
 * The SDK is imported only past the `ANTHROPIC_API_KEY` gate, the same way
 * `instrumentation.ts` treats Sentry (ADR 0016).
 */
// A transcript carries tool results, so it is far larger than a form post.
const MAX_BODY_BYTES = 1_000_000;

async function readBody(request: NextRequest): Promise<unknown | null> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null;
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One server-sent event; `data` is a single JSON line, so no frame splits it. */
const frame = (event: string, data: unknown) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

export async function POST(request: NextRequest) {
  if (!assistantEnabled()) return authJson({ error: 'assistant_not_configured' }, 503);
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  let outcome = 'service_unavailable';
  let streaming = false;
  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access) { outcome = access.error; return apiError(access.error); }
    const limit = checkAssistantRateLimit(access.userId);
    if (!limit.allowed) {
      outcome = 'rate_limited';
      const response = authJson({ error: 'rate_limited' }, 429);
      response.headers.set('Retry-After', String(limit.retryAfter));
      return response;
    }
    const body = turnBody.safeParse(await readBody(request));
    if (!body.success) { outcome = 'invalid_request'; return apiError('invalid_request'); }

    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const facts = await callerFacts(request, access, body.data.locale);
    // Everything that can refuse the turn has answered above with a status;
    // from here the answer is a stream that ends in `done` (today's result) or `error`.
    streaming = true;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // A reader that went away makes enqueue throw; the turn still finishes and is logged.
        const send = (event: string, data: unknown) => { try { controller.enqueue(frame(event, data)); } catch { /* gone */ } };
        void (async () => {
          let result: TurnResult | null = null;
          try {
            result = await runTurn({
              client: new Anthropic({ maxRetries: 1 }),
              model: assistantModel(),
              system: systemPrompt(facts),
              execute: (operation, input) => operation.run({ access, request }, input),
              labels: (_operation, input) => proposalLabels(access, input, facts),
              breaks: (operation, input) => proposalBreaks(request, operation, input),
              providerParams: providerParams(access.businessId, access.userId),
              emit: (event) => send(event.type, event),
            }, body.data.messages);
            outcome = result.stopped ?? 'ok';
            send('done', result);
          } catch (error) {
            // 429 is the provider (or the proxy's whole fallback chain) throttling, 529 Anthropic's overload:
            // busy, not broken, so the panel tries once more instead of reporting a failure.
            const status = (error as { status?: unknown } | null)?.status;
            outcome = status === 429 || status === 529 ? 'assistant_busy' : 'service_unavailable';
            send('error', { error: outcome });
          } finally {
            try { controller.close(); } catch { /* gone */ }
            const rounds = result ? result.messages.filter((message) => message.role === 'assistant').length : undefined;
            logAssistant('assistantTurn', { operation: null, outcome, rounds, reads: result?.ran.length });
          }
        })();
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        // `no-transform` keeps Next's compression and Cloudflare from buffering the
        // frames. `X-Accel-Buffering` asks the same of an nginx-style proxy, if one
        // ever sits in front of the app.
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  } finally {
    if (!streaming) logAssistant('assistantTurn', { operation: null, outcome });
  }
}
