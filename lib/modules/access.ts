import type { ModuleId } from './catalog';
import { moduleAvailable } from './availability';

/** Product availability only. Each caller authenticates and scopes its data separately. */
export function requireModuleAccess(module: ModuleId) {
  return moduleAvailable(module) ? null : { error: 'module_disabled' as const };
}
