import type { NextRequest } from 'next/server';
import { deleteTask, getTask, updateTask } from '@/modules/tasks/server/tasks';
import { tasksError, TASK_BODY_BYTES } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** The task with its checklist and feed. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { taskId } = await params;
    const result = await getTask(request, taskId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ title?, notes?, assigneeEmployeeId?, dueOn?, dueTime?, sectionId?, completed? }`. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, TASK_BODY_BYTES);
    if ('error' in body) return body.error;
    const { taskId } = await params;
    const result = await updateTask(request, taskId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Deletes the task with its checklist and feed. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { taskId } = await params;
    const result = await deleteTask(request, taskId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
