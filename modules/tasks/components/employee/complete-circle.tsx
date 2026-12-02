'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Check } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { call } from '../call';

/** How long a completed row stays in place with Undo before it moves to Done today. */
const HOLD_MS = 5000;

// Rows still holding on this page. The list is read again only once none is,
// so a second row's Undo is not swept away by the first row's move.
let holding = 0;

/**
 * The 44 px completion circle of one row (§3d.7): one tap completes the task at
 * once, the row holds with Undo for a moment and then the list is read again,
 * which moves it to Done today. On a row of Done today the circle reopens it.
 */
export function CompleteCircle({ taskId, title, completed }: { taskId: string; title: string; completed: boolean }) {
  const t = useTranslations('EmployeeTasks');
  const router = useRouter();
  const [done, setDone] = useState(completed);
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const circle = useRef<HTMLButtonElement>(null);

  // Leaving the page mid-hold: the write is already done, so only the count goes.
  useEffect(() => () => {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    holding -= 1;
  }, []);

  const release = () => {
    holding -= 1;
    if (holding === 0) router.refresh();
  };
  const write = async (completed: boolean) => {
    setBusy(true);
    setProblem(null);
    const result = await call<object>(`/api/employee/tasks/${taskId}/complete`, 'POST', { completed });
    setBusy(false);
    if (!('error' in result)) return true;
    setProblem(t('refused', { reason: t.has(`errors.${result.error}`) ? t(`errors.${result.error}`) : t('errors.service_unavailable') }));
    return false;
  };

  async function toggle() {
    if (busy || held) return;
    const next = !done;
    setDone(next);
    if (!(await write(next))) { setDone(!next); return; }
    if (!next) { router.refresh(); return; }
    holding += 1;
    setHeld(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHeld(false);
      release();
    }, HOLD_MS);
  }

  async function undo() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setHeld(false);
    circle.current?.focus();
    if (await write(false)) setDone(false);
    release();
  }

  return (
    <>
      <button
        ref={circle}
        type="button"
        aria-pressed={done}
        aria-label={t('doneLabel', { title })}
        aria-busy={busy || undefined}
        onClick={toggle}
        className="group/circle flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="flex size-7 items-center justify-center rounded-full border-2 border-zinc-500 text-[var(--on-accent)] group-aria-pressed/circle:border-accent group-aria-pressed/circle:bg-accent motion-safe:transition-colors motion-safe:duration-150">
          {done && <Check size={16} weight="bold" {...icon} />}
        </span>
      </button>
      <span role="status" className="order-last flex shrink-0 flex-wrap items-center gap-x-2 text-sm empty:hidden">
        {held && <>
          <span className="text-zinc-600 dark:text-zinc-400">{t('completed')}</span>
          <button type="button" onClick={undo} aria-label={t('undoLabel', { title })} className="inline-flex min-h-11 touch-manipulation items-center rounded-md px-2 font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {t('undo')}
          </button>
        </>}
        {problem && <span className="text-red-700 dark:text-red-300">{problem}</span>}
      </span>
    </>
  );
}
