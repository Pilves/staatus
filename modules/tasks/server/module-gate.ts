import { requireModuleAccess } from '@/lib/modules/access';

/** The deployment gate never grants tenant authority. */
export function requireTasksEnabled() {
  return requireModuleAccess('tasks');
}
