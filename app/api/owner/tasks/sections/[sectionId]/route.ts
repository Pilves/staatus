import type { NextRequest } from 'next/server';
import { deleteSection, updateSection } from '@/modules/tasks/server/sections';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ name }`. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ sectionId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { sectionId } = await params;
    const result = await updateSection(request, sectionId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `?moveTasksTo=<sectionId>` names where a non-empty section's tasks go. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ sectionId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { sectionId } = await params;
    const moveTasksTo = request.nextUrl.searchParams.get('moveTasksTo');
    const result = await deleteSection(request, sectionId, moveTasksTo ? { moveTasksTo } : {});
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
