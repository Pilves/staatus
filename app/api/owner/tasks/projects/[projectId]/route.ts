import type { NextRequest } from 'next/server';
import { deleteProject, getProjectBoard, updateProject } from '@/modules/tasks/server/projects';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** One project's board: `?showCompleted=true`, `?week=YYYY-MM-DD` (any day of that week). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { projectId } = await params;
    const result = await getProjectBoard(request, projectId, Object.fromEntries(request.nextUrl.searchParams));
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ name?, archived? }`. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { projectId } = await params;
    const result = await updateProject(request, projectId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Only a project with no tasks and no recurrences. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { projectId } = await params;
    const result = await deleteProject(request, projectId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
