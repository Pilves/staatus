'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Plus, X, PushPin, Warning, Confetti, Wrench } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { fadeExitShell, statusExitRef } from './exit-shell';
import { useDelayedFeedback } from './use-delayed-feedback';
import type { CalendarNote } from '../../server/calendar-notes';
import styles from './calendar-day-notes.module.css';

/** Closing retains the editor text for this mounted day; only explicit saves write. */
export function CalendarDayNotes({ venue, date, dateLabel, hasNotes, disabled, onBusy, tabIndex, onFocus, children }: {
  venue: string; date: string; dateLabel: string; hasNotes: boolean; disabled: boolean;
  onBusy: (busy: boolean) => void; tabIndex: number; onFocus: () => void; children: ReactNode;
}) {
  const t = useTranslations('CalendarDayNotes'), locale = useLocale(), router = useRouter();
  const titleId = useId(), inputId = useId();
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null), editor = useRef<HTMLTextAreaElement>(null);
  const lock = useRef(false), outside = useRef(false);
  const retry = useRef<{ id: string; body: string } | null>(null);
  const [open, setOpen] = useState(false), [body, setBody] = useState('');
  const [notes, setNotes] = useState<CalendarNote[]>([]), [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState<'read' | 'write' | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const loadingFeedback = useDelayedFeedback(loading), pendingFeedback = useDelayedFeedback(pending);
  function close() {
    if (lock.current) return;
    fadeExitShell(dialog.current); dialog.current?.close(); setOpen(false); requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal(); editor.current?.focus();
    const controller = new AbortController();
    fetch(`/api/owner/calendar/notes?venue=${venue}&date=${date}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('read_failed');
        const value = await response.json() as { notes: CalendarNote[] };
        if (!controller.signal.aborted) { setNotes(value.notes); setLoading(false); }
      }).catch(() => { if (!controller.signal.aborted) { setError('read'); setLoading(false); } });
    return () => controller.abort();
  }, [open, venue, date, loadVersion]);
  useEffect(() => {
    if (!body.trim() && !pending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [body, pending]);
  function insertSymbol(symbol: string) {
    if (lock.current || !editor.current) return;
    const start = editor.current.selectionStart, end = editor.current.selectionEnd;
    const insertion = `${symbol} `;
    const next = body.slice(0, start) + insertion + body.slice(end);
    if (next.length > 2000) return;
    setBody(next); setSaved(false);
    requestAnimationFrame(() => { editor.current?.focus(); editor.current?.setSelectionRange(start + insertion.length, start + insertion.length); });
  }
  async function save(quit: boolean) {
    if (lock.current || !body.trim()) return;
    const text = body.trim();
    const attempt = retry.current?.body === text ? retry.current : { id: crypto.randomUUID(), body: text };
    retry.current = attempt; lock.current = true; setPending(true); onBusy(true); setError(null); setSaved(false);
    try {
      const response = await fetch('/api/owner/calendar/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue, date, ...attempt }) });
      if (!response.ok) throw new Error('write_failed');
      const value = await response.json() as { note: CalendarNote };
      setNotes(previous => [value.note, ...previous.filter(note => note.id !== value.note.id)]);
      setBody(''); setSaved(true); retry.current = null; router.refresh();
      lock.current = false;
      if (quit) close(); else requestAnimationFrame(() => editor.current?.focus());
    } catch { setError('write'); }
    finally { lock.current = false; setPending(false); onBusy(false); }
  }
  return <>
    <button ref={trigger} type="button" className={styles.dayButton} disabled={disabled}
      data-day-notes={date} tabIndex={tabIndex} onFocus={onFocus}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const table = event.currentTarget.closest('table');
        if (event.key === 'ArrowDown') {
          table?.querySelector<HTMLButtonElement>(`tbody [data-calendar-date="${date}"] button[data-calendar-focus]:not(:disabled)`)?.focus();
          return;
        }
        const days = [...(table?.querySelectorAll<HTMLButtonElement>('button[data-day-notes]:not(:disabled)') ?? [])];
        const index = days.indexOf(event.currentTarget);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? days.length - 1 : Math.max(0, Math.min(days.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
        days[next]?.focus();
      }}
      onClick={() => { setSaved(false); setLoading(true); setError(null); setOpen(true); }}>
      {children}
      <span className="sr-only">{t(hasNotes || notes.length ? 'openWithNotes' : 'open', { date: dateLabel })}</span>
      {(hasNotes || notes.length > 0) && <i className={styles.dot} aria-hidden="true" />}
      <Plus className={styles.plus} size={13} {...icon} />
    </button>
    {open && createPortal(<dialog ref={dialog} className={`${styles.dialog} ${notes.length ? styles.withNotes : ''}`} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close(); }}
      onPointerDown={event => { outside.current = event.target === event.currentTarget; }}
      onClick={event => { if (outside.current && event.target === event.currentTarget) close(); outside.current = false; }}>
      <header><h2 id={titleId}>{dateLabel}</h2><button type="button" aria-label={t('close')} disabled={pending} onClick={close}><X size={20} {...icon} /></button></header>
      <div className={styles.content}>
        <form onSubmit={event => { event.preventDefault(); void save(false); }}>
          <div className={styles.editorHeading}>
            <label htmlFor={inputId}>{t('note')}</label>
            <div className={styles.symbols} role="group" aria-label={t('symbols')}>
              {([['📌', 'pin', PushPin], ['⚠️', 'important', Warning], ['🎉', 'event', Confetti], ['🔧', 'maintenance', Wrench]] as const).map(([symbol, label, Icon]) =>
                <button key={label} type="button" disabled={pending} aria-label={t(label)} title={t(label)} onClick={() => insertSymbol(symbol)}><Icon size={18} {...icon} /></button>)}
            </div>
          </div>
          <textarea ref={editor} id={inputId} value={body} maxLength={2000} required rows={5} disabled={pending} onChange={event => { setBody(event.target.value); setSaved(false); }} />
          <p className={styles.audience}>{t('audience')}</p>
          {error && <p role="alert">{t(error === 'read' ? 'loadError' : 'saveError')} {error === 'read' && <button type="button" disabled={pending} className={styles.retry} onClick={() => { setLoading(true); setError(null); setLoadVersion(v => v + 1); }}>{t('retry')}</button>}</p>}
          <div className={styles.actions}>
            <button type="submit" disabled={pending || loading || error === 'read' || !body.trim()}>{t(pendingFeedback ? 'saving' : 'save')}</button>
            <button type="button" className={styles.primary} disabled={pending || loading || error === 'read' || !body.trim()} onClick={() => void save(true)}>{t('saveQuit')}</button>
          </div>
          <p role="status" className={styles.status}>{(saved || loadingFeedback) && <span key={saved ? 'saved' : 'loading'} ref={statusExitRef} className={styles.statusText}>{saved ? t('saved') : t('loading')}</span>}</p>
        </form>
        {notes.length > 0 && <section className={styles.history} aria-label={t('history')}>
          <h3>{t('history')}</h3><ol>{notes.map(note => <li key={note.id}><p>{note.body}</p><time dateTime={note.createdAt}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(note.createdAt))}</time></li>)}</ol>
        </section>}
      </div>
    </dialog>, document.body)}
  </>;
}
