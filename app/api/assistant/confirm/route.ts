import type { NextRequest } from 'next/server';
import { assistantEnabled } from '@/lib/assistant/config';
import { executed } from '@/lib/assistant/summary';
import { confirmBody } from '@/lib/assistant/transcript';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { tenantStaffAccess } from '@/lib/auth/tenant-access';
import { apiError } from '@/lib/http/owner';
import { logAssistant } from '@/lib/logging';
import { operations, operationAvailable, type OperationName } from '@/lib/operations/catalog';

// A `tasks.createMany` proposal of 20 tasks outgrows the 4 KB default; no
// proposal can outgrow this, since a model round writes at most 4096 tokens.
const MAX_BODY_BYTES = 64 * 1024;

/**
 * The person confirmed a proposal (ADR 0030): the write is validated
 * against the catalog schema again and run under the same session the turn
 * ran under — the operation rechecks tenant, role and location scope itself,
 * so a proposal cannot carry more authority than the person holds. Answers
 * the operation's output for the client to hand back as the tool result, or
 * success without it when the output fails its schema.
 */
export async function POST(request: NextRequest) {
  if (!assistantEnabled()) return authJson({ error: 'assistant_not_configured' }, 503);
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  let operation: string | null = null;
  let outcome = 'service_unavailable';
  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access) { outcome = access.error; return apiError(access.error); }
    const body = await readAuthJson(request, MAX_BODY_BYTES);
    if ('error' in body) { outcome = 'invalid_request'; return body.error; }
    const parsed = confirmBody.safeParse(body.data);
    const found = parsed.success && Object.hasOwn(operations, parsed.data.operation) ? operations[parsed.data.operation as OperationName] : undefined;
    if (!parsed.success || !found || !operationAvailable(found) || found.kind !== 'write') { outcome = 'invalid_request'; return apiError('invalid_request'); }
    const input = found.input.safeParse(parsed.data.input);
    if (!input.success) { outcome = 'invalid_request'; return apiError('invalid_request'); }
    operation = found.name;

    const result = await found.run({ access, request }, input.data);
    if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
      outcome = result.error;
      // A refused rule break names its rules, so the assistant can say which changed.
      return apiError(result.error, 'warnings' in result ? { warnings: result.warnings } : undefined);
    }
    // The write has committed: from here on the answer is success, or the
    // model would propose it again and a non-idempotent write would repeat.
    // The parse is what minimises the output (a person comes back as a
    // summary), so an output that fails it is withheld, never sent unparsed.
    const ran = executed(found.name, result);
    const output = found.output.safeParse(result);
    if (!output.success) { outcome = 'output_mismatch'; return authJson({ ran }); }
    outcome = 'ok';
    return authJson({ result: output.data, ran });
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  } finally {
    logAssistant('assistantConfirm', { operation, outcome });
  }
}
