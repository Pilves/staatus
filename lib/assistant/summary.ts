import type { OperationName } from '@/lib/operations/catalog';

/**
 * The "what ran" line under an executed tool: the operation, its outcome and
 * one number the panel can print ("Read 12 shifts"). Deterministic and built
 * from the operation's own output, never from model text.
 */
export type Executed = { operation: string; outcome: 'ok' | string; count: number | null };

type Counter = (output: Record<string, unknown>) => number | null;
const length = (key: string): Counter => (output) => (Array.isArray(output[key]) ? output[key].length : null);
const counters: Partial<Record<OperationName, Counter>> = {
  'locations.list': length('locations'),
  'roles.list': length('roles'),
  'employees.list': length('employees'),
  'periods.list': length('periods'),
  'periods.get': (output) => (output.totals as { shifts?: number } | undefined)?.shifts ?? null,
  'shifts.list': length('shifts'),
  'periods.hours': length('people'),
  'shifts.precheck': (output) => Object.keys((output.precheck as { results?: object } | undefined)?.results ?? {}).length,
  'periods.review': (output) => (output.review as { diff?: { unfilled?: unknown[] } } | undefined)?.diff?.unfilled?.length ?? null,
  'attendance.day': length('rows'),
  'leave.pending': length('requests'),
  'swaps.pending': length('requests'),
  'shifts.assign': length('warnings'),
  'shifts.retime': length('warnings'),
  'periods.generate': (output) => (typeof output.assignedCount === 'number' ? output.assignedCount : null),
};

export function executed(operation: string, output: unknown): Executed {
  if (output && typeof output === 'object' && 'error' in output && typeof output.error === 'string') {
    return { operation, outcome: output.error, count: null };
  }
  const count = counters[operation as OperationName]?.(output as Record<string, unknown>) ?? null;
  return { operation, outcome: 'ok', count };
}
