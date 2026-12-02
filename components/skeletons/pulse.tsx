/**
 * Base pulse block — a single shimmer div shaped by `className`.
 * Uses Tailwind's `animate-pulse` so no new keyframe is needed.
 * Respects `prefers-reduced-motion` via the global animation reset in globals.css.
 * Background uses zinc-200/zinc-700 rather than a hardcoded color so
 * the skeleton sits inside the tenant's surface without accent contamination.
 */
export function Pulse({ className }: { className: string }) {
  return <div aria-hidden className={`rounded-md bg-zinc-200 dark:bg-zinc-700 animate-pulse ${className}`} />;
}
