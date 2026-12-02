'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { EnvelopeSimple, Phone, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { fadeExitShell } from './exit-shell';
import { useDelayedFeedback } from './use-delayed-feedback';
import type { EmployeeContact } from '@/lib/people/contact';
import styles from './calendar-workspace.module.css';

export function CalendarPerson({ employeeId, name, initials, focusKey }: { employeeId: string; name: string; initials: string; focusKey: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={button} type="button" className={styles.personAvatar}
      data-calendar-focus={focusKey} tabIndex={-1} title={name} aria-label={initials ? `${name}, ${initials}` : name} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}><span aria-hidden="true">{initials}</span><span className={styles.personName}>{name}</span></button>
    {open && createPortal(<ContactCard employeeId={employeeId} name={name} initials={initials}
      close={() => { setOpen(false); button.current?.focus({ preventScroll: true }); }} />, document.body)}
  </>;
}

function ContactCard({ employeeId, name, initials, close }: { employeeId: string; name: string; initials: string; close: () => void }) {
  const t = useTranslations('ScheduleContact'), kit = useTranslations('Kit');
  const dialog = useRef<HTMLDialogElement>(null), outsidePress = useRef(false);
  const id = useId();
  const dismiss = () => { fadeExitShell(dialog.current); dialog.current?.close(); close(); };
  const [contact, setContact] = useState<EmployeeContact | null>(null);
  const [failed, setFailed] = useState(false), [photoFailed, setPhotoFailed] = useState(false);
  const loadingFeedback = useDelayedFeedback(!contact && !failed);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const el = dialog.current!;
    const root = document.documentElement, previous = root.style.overflow;
    el.showModal(); root.style.overflow = 'hidden';
    return () => { el.close(); root.style.overflow = previous; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/owner/employees/${employeeId}/contact`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('contact_unavailable');
        const data = await response.json();
        if (!controller.signal.aborted) setContact(data.contact);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [employeeId, attempt]);
  return <dialog ref={dialog} aria-labelledby={id} onCancel={event => { event.preventDefault(); dismiss(); }}
    onPointerDown={event => {
      const r = event.currentTarget.getBoundingClientRect();
      outsidePress.current = event.target === event.currentTarget && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom);
    }} onPointerCancel={() => { outsidePress.current = false; }}
    onClick={event => {
      const r = event.currentTarget.getBoundingClientRect();
      if (outsidePress.current && event.target === event.currentTarget && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)) dismiss();
      outsidePress.current = false;
    }}
    className={`${styles.contactCard} motion-safe:transition-[opacity,transform] motion-safe:duration-[var(--motion-enter-duration)] motion-safe:ease-[var(--motion-enter-ease)] motion-safe:starting:open:transform-[scale(.96)] motion-safe:starting:open:opacity-0 m-auto max-h-[85dvh] w-[calc(100%-24px)] max-w-sm overflow-y-auto overscroll-contain rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-zinc-950 shadow-xl backdrop:bg-zinc-950/35 backdrop:backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50`}>
    <div className="flex justify-end"><button type="button" onClick={dismiss} aria-label={kit('close')} className="flex size-11 items-center justify-center rounded-full hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-accent dark:hover:bg-zinc-900"><X size={20} {...icon} /></button></div>
    <div className="mx-auto -mt-3 flex size-20 items-center justify-center overflow-hidden rounded-full bg-accent/10 text-2xl font-medium text-accent">
      {contact?.photoUrl && !photoFailed
        // Private authenticated image: never send it through the public optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={contact.photoUrl} alt="" width={80} height={80} className="size-full object-cover" onError={() => setPhotoFailed(true)} />
        : <span aria-hidden>{initials}</span>}
    </div>
    <h2 id={id} tabIndex={-1} autoFocus className="mt-4 text-center text-xl font-medium break-words outline-none">{contact?.name ?? name}</h2>
    <div className="mt-5">
      {failed ? <div role="alert" className="text-sm text-zinc-600 dark:text-zinc-400"><p>{t('unavailable')}</p><button type="button" className="mt-2 min-h-11 underline decoration-accent underline-offset-4" onClick={() => { setFailed(false); setAttempt(a => a + 1); }}>{t('retry')}</button></div>
        : !contact ? <p role="status" className="py-3 text-center text-sm text-zinc-600 dark:text-zinc-400">{loadingFeedback ? t('loading') : ''}</p>
        : <>
          {contact.phone && <a href={`tel:${contact.phone.replace(/[^+0-9]/g, '')}`} className="flex min-h-16 items-center gap-3 border-b border-zinc-200 py-3 focus-visible:outline-2 focus-visible:outline-accent dark:border-zinc-800">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><Phone size={21} {...icon} /></span>
            <span className="min-w-0"><span className="block text-xs text-zinc-600 dark:text-zinc-400">{t('phone')}</span><span className="block break-words text-sm">{contact.phone}</span></span>
          </a>}
          {contact.email && <a href={`mailto:${encodeURIComponent(contact.email)}`} className="flex min-h-16 items-center gap-3 py-3 focus-visible:outline-2 focus-visible:outline-accent">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><EnvelopeSimple size={21} {...icon} /></span>
            <span className="min-w-0"><span className="block text-xs text-zinc-600 dark:text-zinc-400">{t('email')}</span><span className="block break-all text-sm">{contact.email}</span></span>
          </a>}
          {!contact.phone && !contact.email && <p className="py-3 text-center text-sm text-zinc-600 dark:text-zinc-400">{t('empty')}</p>}
        </>}
    </div>
  </dialog>;
}
