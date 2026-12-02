'use client';

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, SortAscending } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { captureExitShell, clearExitShells } from './exit-shell';
import styles from './calendar-workspace.module.css';

/** One business-wide order, shared by Schedule and People. */
export function CalendarRoleOrder({ roles }: { roles: { id: string; name: string }[] }) {
  const t = useTranslations('ScheduleCalendar');
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const [expected, setExpected] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const exit = useRef<() => void>(() => {});
  useLayoutEffect(() => { if (open) exit.current = captureExitShell(panel.current) ?? (() => {}); }, [open]);
  const order = roles.map(role => role.id).join(',');
  useEffect(() => {
    if (expected === null) return;
    if (order === expected) { lock.current = false; setExpected(null); setPending(false); setError(false); return; }
    // Keep the old order locked until the server confirms the saved permutation.
    const timer = window.setTimeout(() => setError(true), 5000);
    return () => window.clearTimeout(timer);
  }, [expected, order]);
  async function save(ids: string[]) {
    if (lock.current) return;
    lock.current = true; setPending(true); setError(false);
    try {
      const response = await fetch('/api/owner/roles/order', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roleIds: ids }),
      });
      if (!response.ok) throw new Error('refused');
      setExpected(ids.join(','));
      router.refresh();
    } catch { setError(true); }
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= roles.length || from === to) return;
    const ids = roles.map(role => role.id);
    const [id] = ids.splice(from, 1); ids.splice(to, 0, id);
    void save(ids);
  }
  function drop(event: DragEvent, to: number) {
    event.preventDefault();
    const from = roles.findIndex(role => role.id === dragging);
    setDragging(null);
    if (from >= 0) move(from, to);
  }
  if (roles.length < 2) return null;
  return <details className="relative text-sm" onToggle={event => {
    if (event.target !== event.currentTarget) return;
    const next = event.currentTarget.open;
    if (next) clearExitShells(); else exit.current();
    setOpen(next);
  }}>
    <summary onClick={event => { if (event.currentTarget.parentElement?.hasAttribute('open')) exit.current = captureExitShell(panel.current) ?? (() => {}); }} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 py-2 underline decoration-zinc-400 underline-offset-4"><SortAscending size={18} {...icon} />{t('orderRoles')}</summary>
    {open && <div ref={panel} className={`${styles.roleOrderPanel} absolute right-0 z-30 w-64 rounded-md border border-zinc-300 bg-zinc-50 p-3 shadow-lg dark:border-zinc-700 dark:bg-zinc-950`}>
      {error && <p role="alert">{t('orderRolesError')}{pending && <button type="button" onClick={() => expected === null ? window.location.reload() : router.refresh()}>{t('orderRolesRetry')}</button>}</p>}
      <ol>{roles.map((role, index) => <li key={role.id} draggable={!pending} onDragStart={() => setDragging(role.id)} onDragEnd={() => setDragging(null)} onDragOver={event => event.preventDefault()} onDrop={event => drop(event, index)} className="flex items-center gap-1 border-t border-zinc-200 py-1 dark:border-zinc-800">
        <span className="min-w-0 flex-1 truncate">{role.name}</span>
        <button type="button" className="grid size-11 place-items-center rounded-md disabled:opacity-40" disabled={pending || index === 0} aria-label={t('moveRoleUp', { role: role.name })} title={t('moveRoleUp', { role: role.name })} onClick={() => move(index, index - 1)}><ArrowUp size={16} {...icon} /></button>
        <button type="button" className="grid size-11 place-items-center rounded-md disabled:opacity-40" disabled={pending || index === roles.length - 1} aria-label={t('moveRoleDown', { role: role.name })} title={t('moveRoleDown', { role: role.name })} onClick={() => move(index, index + 1)}><ArrowDown size={16} {...icon} /></button>
      </li>)}</ol>
    </div>}
  </details>;
}
