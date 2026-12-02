import Link from 'next/link';
import type { ReactNode } from 'react';
import { secondaryButtonClass } from '@/components/kit/form-styles';

/**
 * An employee page with nothing in it (§4.5: name the next action): one
 * 48 px glyph in a quiet grey, the sentence, and the action as a button a
 * thumb can reach, centred in the space the content would have taken.
 */
export function EmptyState({ icon, text, action }: {
  /** A Phosphor icon; it gets its size and colour here. */
  icon: ReactNode;
  text: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="flex flex-col items-center px-4 py-16 text-center">
      <span aria-hidden className="text-zinc-300 [&>svg]:size-12 dark:text-zinc-700">{icon}</span>
      <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{text}</p>
      {action && (
        <Link href={action.href} className={`${secondaryButtonClass} mt-6 inline-flex items-center [-webkit-tap-highlight-color:transparent] active:bg-zinc-200 dark:active:bg-zinc-800`}>
          {action.label}
        </Link>
      )}
    </div>
  );
}
