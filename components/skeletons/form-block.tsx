import { Pulse } from './pulse';

/**
 * A skeleton that stands in for a form section (label + input pairs).
 * Owner pages open with a create form before the list, so this keeps the
 * layout height stable while the real content loads.
 */
export function FormBlock() {
  return (
    <div aria-hidden className="space-y-4">
      <div className="space-y-1">
        <Pulse className="h-3 w-24" />
        <Pulse className="h-9 w-full max-w-xs" />
      </div>
      <div className="space-y-1">
        <Pulse className="h-3 w-32" />
        <Pulse className="h-9 w-full max-w-xs" />
      </div>
      <Pulse className="h-9 w-28" />
    </div>
  );
}
