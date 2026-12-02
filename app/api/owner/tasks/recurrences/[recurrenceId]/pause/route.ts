import type { NextRequest } from 'next/server';
import { pauseRecurrence } from '@/modules/tasks/server/recurrences';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ paused }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ recurrenceId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { recurrenceId } = await params;
    const result = await pauseRecurrence(request, recurrenceId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
