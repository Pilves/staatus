import type { NextRequest } from 'next/server';
import { createTasks, deleteTasks, updateTasks } from '@/modules/tasks/server/tasks';
import { tasksError, TASK_BATCH_BODY_BYTES, TASK_BODY_BYTES } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ sectionId, tasks: [...] }`, up to 20, all or nothing. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, TASK_BATCH_BODY_BYTES);
    if ('error' in body) return body.error;
    const result = await createTasks(request, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ ids, patch }`, up to 100 tasks of one project, all or nothing. */
export async function PATCH(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, TASK_BODY_BYTES);
    if ('error' in body) return body.error;
    const result = await updateTasks(request, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ ids }`, up to 100 tasks of one project, all or nothing; no undo. */
export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, TASK_BODY_BYTES);
    if ('error' in body) return body.error;
    const result = await deleteTasks(request, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
