import { TASK_BATCH_BODY_BYTES, TASK_BODY_BYTES } from '@/modules/tasks/server/http';
import type { OperationName } from './catalog';

/**
 * The REST face of the catalog (`docs/api/v1.md`): one explicit row per
 * operation, matched by method and path under `/api/v1`. Path parameters
 * (`:periodId`) become fields of the operation's input, alongside the query
 * string on a GET and the JSON body on a POST — so the catalog's input
 * schema is the only validation there is. A route never carries its own
 * logic; `app/api/v1/[...op]/route.ts` dispatches through this table.
 */
/** `maxBytes` raises the 4 KB body limit for a write whose text can be longer: the Tasks routes' own limits. */
export type Route = { method: 'GET' | 'POST'; path: string; operation: OperationName; maxBytes?: number };

export const routes: readonly Route[] = [
  { method: 'GET', path: '/locations', operation: 'locations.list' },
  { method: 'GET', path: '/roles', operation: 'roles.list' },
  { method: 'POST', path: '/roles', operation: 'roles.create' },
  { method: 'POST', path: '/roles/:roleId', operation: 'roles.update' },
  { method: 'POST', path: '/roles/:roleId/remove', operation: 'roles.remove' },
  { method: 'GET', path: '/employees', operation: 'employees.list' },
  { method: 'POST', path: '/people', operation: 'people.create' },
  { method: 'POST', path: '/people/:employeeId', operation: 'people.update' },
  { method: 'GET', path: '/periods', operation: 'periods.list' },
  { method: 'GET', path: '/periods/:periodId', operation: 'periods.get' },
  { method: 'GET', path: '/periods/:periodId/hours', operation: 'periods.hours' },
  { method: 'GET', path: '/shifts', operation: 'shifts.list' },
  { method: 'POST', path: '/periods', operation: 'periods.create' },
  { method: 'POST', path: '/periods/:periodId/versions', operation: 'periods.nextVersion' },
  { method: 'GET', path: '/periods/:periodId/review', operation: 'periods.review' },
  { method: 'POST', path: '/periods/:periodId/generate', operation: 'periods.generate' },
  { method: 'POST', path: '/periods/:periodId/publish', operation: 'periods.publish' },
  { method: 'GET', path: '/periods/:periodId/shifts/:shiftId/precheck', operation: 'shifts.precheck' },
  { method: 'POST', path: '/periods/:periodId/shifts/:shiftId/assign', operation: 'shifts.assign' },
  { method: 'POST', path: '/periods/:periodId/shifts/:shiftId/unassign', operation: 'shifts.unassign' },
  { method: 'POST', path: '/periods/:periodId/shifts', operation: 'shifts.create' },
  { method: 'POST', path: '/periods/:periodId/shifts/:shiftId', operation: 'shifts.retime' },
  { method: 'POST', path: '/periods/:periodId/shifts/:shiftId/remove', operation: 'shifts.remove' },
  { method: 'GET', path: '/attendance/day', operation: 'attendance.day' },
  { method: 'GET', path: '/leave', operation: 'leave.pending' },
  { method: 'POST', path: '/leave/:leaveRequestId', operation: 'leave.decide' },
  { method: 'GET', path: '/swaps', operation: 'swaps.pending' },
  { method: 'POST', path: '/swaps/:swapId', operation: 'swaps.decide' },
  { method: 'GET', path: '/tasks/projects', operation: 'tasks.projects' },
  { method: 'GET', path: '/tasks/projects/:projectId', operation: 'tasks.board' },
  { method: 'GET', path: '/tasks/:taskId', operation: 'tasks.get' },
  { method: 'POST', path: '/tasks', operation: 'tasks.create', maxBytes: TASK_BODY_BYTES },
  { method: 'POST', path: '/tasks/batch', operation: 'tasks.createMany', maxBytes: TASK_BATCH_BODY_BYTES },
  { method: 'POST', path: '/tasks/:taskId', operation: 'tasks.update', maxBytes: TASK_BODY_BYTES },
  { method: 'POST', path: '/tasks/:taskId/complete', operation: 'tasks.complete' },
  { method: 'POST', path: '/tasks/:taskId/comments', operation: 'tasks.comment', maxBytes: TASK_BODY_BYTES },
];

/** The row for one request and the path parameters it names, or null when nothing matches. */
export function matchRoute(method: string, segments: string[]): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    const parts = route.path.slice(1).split('/');
    if (parts.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matched = parts.every((part, index) => {
      if (part.startsWith(':')) {
        params[part.slice(1)] = segments[index];
        return true;
      }
      return part === segments[index];
    });
    if (matched) return { route, params };
  }
  return null;
}
