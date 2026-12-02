import type { NextRequest } from 'next/server';
import { deleteChecklistItem, updateChecklistItem } from '@/modules/tasks/server/checklist';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ text }`. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { itemId } = await params;
    const result = await updateChecklistItem(request, itemId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Removes one item. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { itemId } = await params;
    const result = await deleteChecklistItem(request, itemId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
