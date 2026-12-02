/** Deployment configuration alone determines availability. Tenant identity and
 * the caller's permissions are checked by the operation that uses the module. */
export function moduleAvailable(module: string): boolean {
  if (module !== 'tasks') return module === 'scheduling' || module === 'attendance';
  const root = (process.env.APP_ROOT_DOMAIN ?? '').trim().toLowerCase().replace(/^\.|\.$/g, '');
  if (root === 'olek.app') return true;
  if (!root || /(?:^|\.)(?:staatus\.work|olek\.app)$/.test(root)) return false;
  return process.env.SELF_HOSTED_TASKS === '1';
}
