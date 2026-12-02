'use client';

import { useEffect, useRef, useState } from 'react';

export function CopyAddress({
  address,
  label,
  copied,
  error,
}: {
  address: string;
  label: string;
  copied: string;
  error: string;
}) {
  const [status, setStatus] = useState<'idle' | 'done' | 'error'>('idle');
  // Same focus-on-error convention as the rest of the app's inline forms
  // (components/kit/form-kit.ts's `feedback` ref) — a keyboard/AT user gets
  // taken to the failure instead of relying on aria-live alone.
  const feedback = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (status === 'error') feedback.current?.focus();
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setStatus('done');
    } catch {
      setStatus('error');
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-live="polite"
        className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm text-zinc-700 underline decoration-accent underline-offset-4 outline-offset-4 select-none focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px dark:text-zinc-300"
      >
        {status === 'done' ? copied : label}
      </button>
      {status === 'error' && (
        <span ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {error}
        </span>
      )}
    </>
  );
}
