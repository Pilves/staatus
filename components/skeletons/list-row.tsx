import { Pulse } from './pulse';

/**
 * One skeleton row in a `divide-y` list — matches the two-line pattern used by
 * owner list pages (name + meta beneath).
 */
export function ListRow() {
  return (
    <li aria-hidden className="py-5">
      <Pulse className="h-4 w-56" />
      <Pulse className="mt-2 h-3 w-36" />
    </li>
  );
}
