import { authJson } from '../auth/http';
import type { SettingsError } from './settings';

const statuses: Record<SettingsError, number> = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
};

export function settingsError(error: SettingsError) {
  return authJson({ error }, statuses[error] ?? 400);
}
