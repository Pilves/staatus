import { Pulse } from './pulse';

/** A skeleton stand-in for a single line of text at a given width. */
export function TextLine({ className = 'h-4 w-48' }: { className?: string }) {
  return <Pulse className={className} />;
}
