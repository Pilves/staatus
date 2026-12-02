import { authJson } from '@/lib/auth/http';
import { apiError } from '@/lib/http/owner';
import {
  BUSINESS_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, MAX_IMAGE_INPUT_BYTES, MAX_PDF_BYTES,
} from '../attachment-limits';

/**
 * The codes Tasks adds (§3d.4 "Refusals"). Access, `not_found` and
 * `module_disabled` use the shared mapper, as attendance's do, so the
 * modules cannot drift on what a 401 or a 403 means. An ineligible assignee, a holder who has left by a new date,
 * an archived or non-empty project, the last section and a full task or
 * business are conflicts with the current state; malformed input is the caller's.
 */
const statuses: Record<string, number> = {
  invalid_input: 400,
  assignee_not_eligible: 409,
  assignee_left: 409,
  project_archived: 409,
  project_not_empty: 409,
  last_section: 409,
  invalid_image: 400,
  too_large: 413,
  unsupported_type: 415,
  attachment_limit: 409,
  storage_full: 409,
};

/** An attachment refusal names the limit it met (§3d.8). */
const limits: Record<string, Record<string, number>> = {
  too_large: { imageLimitBytes: MAX_IMAGE_INPUT_BYTES, pdfLimitBytes: MAX_PDF_BYTES },
  attachment_limit: { limit: MAX_ATTACHMENTS_PER_TASK },
  storage_full: { limitBytes: BUSINESS_ATTACHMENT_BYTES },
};

export function tasksError(error: string) {
  const status = statuses[error];
  return status === undefined ? apiError(error) : authJson({ error, ...limits[error] }, status);
}

/** Task writes carry notes up to 5,000 characters; a batch carries up to 20 of them. */
export const TASK_BODY_BYTES = 32 * 1024;
export const TASK_BATCH_BODY_BYTES = 20 * TASK_BODY_BYTES;

/** The largest image a multipart upload carries, with room for its framing and a comment id. */
const UPLOAD_BODY_BYTES = MAX_IMAGE_INPUT_BYTES + 64 * 1024;

/**
 * A multipart upload, bounded while the stream is read rather than by the
 * declared length, then parsed: one `file` and at most one `eventId`.
 */
export async function readUpload(request: Request): Promise<{ file: unknown; eventId: unknown } | { error: 'too_large' | 'invalid_input' }> {
  if (Number(request.headers.get('content-length')) > UPLOAD_BODY_BYTES) return { error: 'too_large' };
  const reader = request.body?.getReader();
  if (!reader) return { error: 'invalid_input' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > UPLOAD_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { error: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { error: 'invalid_input' };
  } finally {
    reader.releaseLock();
  }
  try {
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
    if (form.getAll('file').length !== 1 || form.getAll('eventId').length > 1) return { error: 'invalid_input' };
    return { file: form.get('file'), eventId: form.get('eventId') };
  } catch {
    return { error: 'invalid_input' };
  }
}
