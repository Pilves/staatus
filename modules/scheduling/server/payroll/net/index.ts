import { et } from './et';
import type { Engine } from './types';

/**
 * One engine per jurisdiction the business is registered in
 * (`business.jurisdiction`). A jurisdiction without one is refused, never
 * estimated with another country's rules. The Netherlands follows .
 * `unknown`: each engine validates the profile it is given with its own schema.
 */
const ENGINES: Record<string, Engine<unknown>> = { ET: et };

export function engineFor(jurisdiction: string): Engine<unknown> | null {
  return Object.hasOwn(ENGINES, jurisdiction) ? ENGINES[jurisdiction] : null;
}

export type { Engine, Estimate, Line } from './types';
