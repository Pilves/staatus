import { isReserved } from '../tenant/reserved';

type BusinessFieldErrors = { name?: 'invalid_name'; subdomain?: 'invalid_subdomain' | 'reserved_subdomain' };

function read(input: unknown) {
  const fields = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  return {
    name: typeof fields.name === 'string' ? fields.name.trim() : '',
    subdomain: typeof fields.subdomain === 'string' ? fields.subdomain.trim().toLowerCase() : '',
  };
}

/** Every field's problem at once, so a form can mark all of them; empty when the input is valid. */
export function businessFieldErrors(input: unknown): BusinessFieldErrors {
  const { name, subdomain } = read(input);
  const errors: BusinessFieldErrors = {};
  if (!name || [...name].length > 200 || name.includes('\0')) errors.name = 'invalid_name';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) errors.subdomain = 'invalid_subdomain';
  else if (isReserved(subdomain)) errors.subdomain = 'reserved_subdomain';
  return errors;
}

export function validateBusinessInput(input: unknown) {
  const errors = businessFieldErrors(input);
  const error = errors.name ?? errors.subdomain;
  return error ? { error } : { data: read(input) };
}
