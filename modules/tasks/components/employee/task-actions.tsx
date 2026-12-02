'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonClass, checkboxClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { call } from '../call';

// The writes of the employee's task page (§3d.7): tick a checklist item, post
// a comment, complete or reopen. Each goes to its own employee route and the
// page is then read again on the server, so the activity shows what was recorded.

function useWrite() {
  const t = useTranslations('EmployeeTasks');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function send(path: string, body: unknown) {
    if (busy) return false;
    setBusy(true);
    setProblem(null);
    const result = await call<object>(path, 'POST', body);
    setBusy(false);
    if ('error' in result) {
      setProblem(t('refused', { reason: t.has(`errors.${result.error}`) ? t(`errors.${result.error}`) : t('errors.service_unavailable') }));
      return false;
    }
    router.refresh();
    return true;
  }
  return { busy, problem, send };
}

const problemClass = 'mt-2 text-sm leading-6 text-red-700 dark:text-red-300';

export function ChecklistItem({ id, text, done }: { id: string; text: string; done: boolean }) {
  const { busy, problem, send } = useWrite();
  const [checked, setChecked] = useState(done);
  return (
    <li>
      <label className="flex min-h-11 cursor-pointer touch-manipulation items-center gap-3 py-1 text-base">
        <input
          type="checkbox"
          className={checkboxClass}
          checked={checked}
          disabled={busy}
          onChange={async (event) => {
            const next = event.target.checked;
            setChecked(next);
            if (!(await send(`/api/employee/tasks/checklist/${id}/done`, { done: next }))) setChecked(!next);
          }}
        />
        <span className={`[overflow-wrap:anywhere] ${checked ? 'text-zinc-600 line-through dark:text-zinc-400' : ''}`}>{text}</span>
      </label>
      {problem && <p role="alert" className={problemClass}>{problem}</p>}
    </li>
  );
}

export function CommentBox({ taskId }: { taskId: string }) {
  const t = useTranslations('EmployeeTasks');
  const id = useId();
  const { busy, problem, send } = useWrite();
  const [body, setBody] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (body.trim() === '') return;
    if (await send(`/api/employee/tasks/${taskId}/comments`, { body })) setBody('');
  }
  return (
    <form onSubmit={submit} className="mt-4">
      <label htmlFor={id} className={labelClass}>{t('comment')}</label>
      <textarea id={id} value={body} onChange={(event) => setBody(event.target.value)} rows={3} maxLength={2000} className={`${fieldClass} mt-2`} />
      {problem && <p role="alert" className={problemClass}>{problem}</p>}
      <button type="submit" disabled={busy || body.trim() === ''} aria-busy={busy || undefined} className={`${secondaryButtonClass} mt-3`}>{t('send')}</button>
    </form>
  );
}

export function CompleteFooter({ taskId, completed }: { taskId: string; completed: boolean }) {
  const t = useTranslations('EmployeeTasks');
  const { busy, problem, send } = useWrite();
  return (
    <div className="sticky bottom-0 z-10 mt-10 border-t border-zinc-300 bg-zinc-50 py-3 dark:border-zinc-700 dark:bg-zinc-950">
      {problem && <p role="alert" className="mb-2 text-sm leading-6 text-red-700 dark:text-red-300">{problem}</p>}
      <button
        type="button"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => send(`/api/employee/tasks/${taskId}/complete`, { completed: !completed })}
        className={completed ? `${secondaryButtonClass} w-full sm:w-auto` : buttonClass}
      >
        {t(completed ? 'reopen' : 'markComplete')}
      </button>
    </div>
  );
}
