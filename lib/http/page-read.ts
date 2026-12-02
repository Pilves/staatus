import { notFound, redirect } from 'next/navigation';
import { logAdminFailure } from '../logging';
import type { ModuleId } from '../modules/catalog';

const moduleUnavailableReasons = ['module_disabled', 'subscription_required', 'attendance_disabled'];

/**
 * The module and reason a gated read failed for, carried through the redirect
 * as query params so `/module-unavailable` can name what blocked the user
 * instead of rediscovering it client-side.
 */
export function moduleUnavailablePath(moduleId: ModuleId | undefined, reason: string) {
  const params = new URLSearchParams({ reason });
  if (moduleId) params.set('module', moduleId);
  return `/module-unavailable?${params}`;
}

/**
 * Settles one page read. A thrown read is logged and reported as failed
 * so the page can offer a retry instead of an invented empty list; an access
 * error takes the shared denial path — redirect, AccessDenied or 404.
 */
export function pageRead<T>(
  settled: PromiseSettledResult<T>,
  options: { optionalModule?: boolean; moduleId?: ModuleId } = {},
): { ok: Exclude<T, { error: string }> } | { denied: true } | { failed: true } | { unavailable: true } {
  if (settled.status === 'rejected') {
    logAdminFailure('ownerManagementRead');
    return { failed: true };
  }
  const error = (settled.value as { error?: unknown }).error;
  if (typeof error === 'string') {
    if (error === 'unauthorized') redirect('/login');
    if (moduleUnavailableReasons.includes(error)) {
      if (options.optionalModule) return { unavailable: true };
      redirect(moduleUnavailablePath(options.moduleId, error));
    }
    if (error === 'forbidden') return { denied: true };
    notFound();
  }
  return { ok: settled.value as Exclude<T, { error: string }> };
}
