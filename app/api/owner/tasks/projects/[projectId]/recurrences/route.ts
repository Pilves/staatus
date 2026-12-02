import type { NextRequest } from 'next/server';
import { createRecurrence, listRecurrences, RECURRENCE_BODY_BYTES } from '@/modules/tasks/server/recurrences';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** The project's recurrences, with the tasks each created this week. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { projectId } = await params;
    const result = await listRecurrences(request, projectId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ sectionId, title, weekdays, notes?, checklist?, assigneeEmployeeId?, dueTime?, startsOn?, endsOn? }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, RECURRENCE_BODY_BYTES);
    if ('error' in body) return body.error;
    const { projectId } = await params;
    const result = await createRecurrence(request, projectId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
