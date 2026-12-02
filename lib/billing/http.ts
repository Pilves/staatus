import { authJson } from '../auth/http';

const statuses: Record<string, number> = {
  not_found: 404, unauthorized: 401, forbidden: 403,
  invalid_request: 400, monthly_exists: 409, checkout_expired: 409, checkout_completed: 409, billing_not_configured: 503,
};
export function billingResponse(result: { error: string } | object) {
  return 'error' in result ? authJson(result, statuses[String(result.error)] ?? 400) : authJson(result);
}
