import type { NextRequest } from 'next/server';
import { deleteRecurrence, RECURRENCE_BODY_BYTES, updateRecurrence } from '@/modules/tasks/server/recurrences';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Any of the create fields; changes the dates generated from now on. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ recurrenceId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, RECURRENCE_BODY_BYTES);
    if ('error' in body) return body.error;
    const { recurrenceId } = await params;
    const result = await updateRecurrence(request, recurrenceId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** The tasks it created stay. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ recurrenceId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { recurrenceId } = await params;
    const result = await deleteRecurrence(request, recurrenceId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
