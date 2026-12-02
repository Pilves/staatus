'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Clock, FileText, PaperPlaneTilt } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { usePressMotion } from '@/components/kit/native/use-press-motion';
import { springDriver, springs } from '@/components/kit/native/spring';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit } from '@/components/kit/form-kit';
import styles from './message-form.module.css';

type Option = { id: string; name: string };
const TEXT_MAX = 500;
const radioClass = 'size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * One message to the team. `preset` is the days-off reminder text
 * the server composed for the next period; `today` is the tenant's local day,
 * the earliest a scheduled send can be dated and the default monthly day.
 */
export function MessageForm({ locations, roles, preset, today }: { locations: Option[]; roles: Option[]; preset: string; today: string }) {
  const t = useTranslations('OwnerMessages');
  const id = useId();
  const timingFields = useRef<HTMLFieldSetElement>(null);
  const templateButton = useRef<HTMLButtonElement>(null);
  const timingSummary = useRef<HTMLElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const templatePress = usePressMotion(templateButton);
  const timingPress = usePressMotion(timingSummary);
  const sendPress = usePressMotion(sendButton);
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const [audience, setAudience] = useState('all');
  const [text, setText] = useState('');
  const [when, setWhen] = useState<'now' | 'later' | 'monthly'>('now');
  const [date, setDate] = useState(today);
  const [day, setDay] = useState(String(Number(today.slice(8, 10))));
  const [time, setTime] = useState('09:00');

  useEffect(() => {
    const node = feedback.current;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!saved || pending || !node || reduced.matches) return;
    const pulse = springDriver(0.97, value => { node.style.transform = `scale(${value})`; }, springs.snappy);
    const stop = () => { pulse.stop(); node.style.removeProperty('transform'); };
    const onMotionChange = () => { if (reduced.matches) stop(); };
    reduced.addEventListener('change', onMotionChange);
    pulse.set(0.97);
    pulse.to(1);
    return () => { reduced.removeEventListener('change', onMotionChange); stop(); };
  }, [saved, pending, feedback]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [kind, targetId] = audience.split(':');
    const body = {
      audience: kind === 'all' ? { kind } : { kind, id: targetId },
      text,
      ...(when === 'later' ? { sendAt: { date, time } } : when === 'monthly' ? { repeat: { day: Number(day), time } } : {}),
    };
    await send('/api/owner/messages', body, 'message', () => { setText(''); setWhen('now'); });
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="max-w-prose space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="space-y-2">
        <label htmlFor={`${id}-audience`} className={labelClass}>{t('audience')}</label>
        <select id={`${id}-audience`} name="audience" value={audience} disabled={pending} onChange={(event) => { setAudience(event.target.value); clear(); }} className={selectClass}>
          <option value="all">{t('everyone')}</option>
          {locations.length > 1 && locations.map((option) => <option key={option.id} value={`location:${option.id}`}>{t('atLocation', { name: option.name })}</option>)}
          {roles.map((option) => <option key={option.id} value={`role:${option.id}`}>{t('inRole', { name: option.name })}</option>)}
        </select>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-text`} className={labelClass}>{t('text')}</label>
        <div role="group" aria-label={t('templates')} className="flex flex-wrap gap-2">
          <button ref={templateButton} {...templatePress} type="button" disabled={pending} onClick={() => { setText(preset); clear(); }} className={`${secondaryButtonClass} ${styles.template} inline-flex items-center gap-2 rounded-full!`}><FileText size={16} {...icon} />{t('daysOffPreset')}</button>
        </div>
        <textarea id={`${id}-text`} name="text" required rows={4} maxLength={TEXT_MAX} disabled={pending} value={text} aria-describedby={TEXT_MAX - text.length < 50 ? `${id}-text-help` : undefined} onChange={(event) => { setText(event.target.value); clear(); }} className={fieldClass} />
        {TEXT_MAX - text.length < 50 && <p id={`${id}-text-help`} role="status" className={helpClass}>{t('textHelp', { left: TEXT_MAX - text.length })}</p>}
      </div>
      <details className={`${styles.timing} space-y-2`} onToggle={(event) => {
        if (timingFields.current) timingFields.current.inert = !event.currentTarget.open;
      }} onInvalidCapture={(event) => {
        if (timingFields.current) timingFields.current.inert = false;
        event.currentTarget.open = true;
      }}>
        <summary ref={timingSummary} {...timingPress} onClickCapture={(event) => {
          const details = event.currentTarget.parentElement as HTMLDetailsElement;
          if (timingFields.current) timingFields.current.inert = details.open;
        }} className="min-h-11 cursor-pointer touch-manipulation rounded-md border border-zinc-300 px-3 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:border-zinc-700">
          <Clock size={16} {...icon} className="mr-2 inline-block align-[-3px]" /><span className="font-medium">{t('when')}</span>{' · '}{t(when === 'now' ? 'sendNow' : when === 'later' ? 'sendLater' : 'sendMonthly')}
        </summary>
      <fieldset ref={timingFields} disabled={pending} className="space-y-2">
        <legend className="sr-only">{t('when')}</legend>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
          <input type="radio" name="when" value="now" checked={when === 'now'} onChange={() => { setWhen('now'); clear(); }} className={radioClass} />
          {t('sendNow')}
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
          <input type="radio" name="when" value="later" checked={when === 'later'} onChange={() => { setWhen('later'); clear(); }} className={radioClass} />
          {t('sendLater')}
        </label>
        {when === 'later' && (
          <div className="flex flex-wrap gap-3 pl-7">
            <div className="min-w-40 flex-1 space-y-2">
              <label htmlFor={`${id}-date`} className={labelClass}>{t('date')}</label>
              <input id={`${id}-date`} type="date" required min={today} value={date} onChange={(event) => { setDate(event.target.value); clear(); }} className={`${fieldClass} tabular-nums`} />
            </div>
            <div className="min-w-28 space-y-2">
              <label htmlFor={`${id}-time`} className={labelClass}>{t('time')}</label>
              <input id={`${id}-time`} type="time" required value={time} onChange={(event) => { setTime(event.target.value); clear(); }} className={`${fieldClass} tabular-nums`} />
            </div>
            <p className={`${helpClass} basis-full`}>{t('timeZoneHelp')}</p>
          </div>
        )}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
          <input type="radio" name="when" value="monthly" checked={when === 'monthly'} onChange={() => { setWhen('monthly'); clear(); }} className={radioClass} />
          {t('sendMonthly')}
        </label>
        {when === 'monthly' && (
          <div className="flex flex-wrap gap-3 pl-7">
            <div className="min-w-28 space-y-2">
              <label htmlFor={`${id}-day`} className={labelClass}>{t('dayOfMonth')}</label>
              <select id={`${id}-day`} value={day} onChange={(event) => { setDay(event.target.value); clear(); }} className={`${selectClass} tabular-nums`}>
                {Array.from({ length: 31 }, (_, index) => String(index + 1)).map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </div>
            <div className="min-w-28 space-y-2">
              <label htmlFor={`${id}-monthly-time`} className={labelClass}>{t('time')}</label>
              <input id={`${id}-monthly-time`} type="time" required value={time} onChange={(event) => { setTime(event.target.value); clear(); }} className={`${fieldClass} tabular-nums`} />
            </div>
            <p className={`${helpClass} basis-full`}>{t('monthlyHelp')}</p>
          </div>
        )}
      </fieldset>
      </details>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error === 'invalidRequest' || error === 'unauthorized' || error === 'forbidden' || error === 'unknownLocation' || error === 'unknownRole' ? error : 'unavailable')}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('queued')}</p>}
      <p role="status" className="sr-only">{pending ? t('sending') : ''}</p>
      <button ref={sendButton} {...sendPress} type="submit" disabled={pending} aria-busy={pending} className={`${buttonClass} ${styles.send} inline-flex items-center justify-center gap-2`}><PaperPlaneTilt size={18} {...icon} />{t(pending ? 'sending' : when === 'now' ? 'send' : 'schedule')}</button>
    </form>
  );
}

/** Takes one scheduled message off the queue; for a monthly one, every later send with it. */
export function CancelMessage({ messageId, name, repeating }: { messageId: string; name: string; repeating: boolean }) {
  const t = useTranslations('OwnerMessages');
  const { pending, error, feedback, sendDelete } = useFormSubmit();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={pending} onClick={() => void sendDelete(`/api/owner/messages/${messageId}`)} className={secondaryButtonClass} aria-label={t(repeating ? 'cancelSeriesLabel' : 'cancelLabel', { name })}>
        {t(pending ? 'cancelling' : 'cancel')}
      </button>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error === 'notFound' ? 'cancelGone' : 'unavailable')}</p>}
    </div>
  );
}
