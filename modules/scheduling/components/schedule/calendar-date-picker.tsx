'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CaretDown, ArrowLeft, ArrowRight, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { fadeExitShell } from './exit-shell';
import { calendarDates } from '../../server/calendar-view';
import { monthWeeks, isoWeek } from '../../server/calendar-navigation';
import styles from './calendar-date-picker.module.css';
import { useMonthDialPreference } from '@/lib/calendar/month-dial-preference';
import { CalendarMonthDial } from './calendar-month-dial';

type View = 'month' | 'week';
const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthKey = (index: number) => `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;

export function CalendarDatePicker(props: Parameters<typeof LegacyDatePicker>[0]) {
  const dialEnabled = useMonthDialPreference();
  return props.mobile && dialEnabled ? <CalendarMonthDial {...props} /> : <LegacyDatePicker {...props} />;
}

/** View-only navigation. The open popover owns its scroll, never the page behind it. */
function LegacyDatePicker({ date, view, heading, today, onOpen, onNavigate, mobile = false }: {
  date: string; view: View; heading: string; today: string; mobile?: boolean;
  onOpen: () => void; onNavigate: (date: string, view: View) => void;
}) {
  const t = useTranslations('ScheduleNavigation'), id = useId();
  const closeLabel = useTranslations('ScheduleCalendar')('close');
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const modal = dialog.current;
    if (mobile) modal?.showModal();
    const root = document.documentElement;
    const previous = root.style.overflow;
    const padding = document.body.style.paddingRight;
    const gap = window.innerWidth - root.clientWidth;
    root.style.overflow = 'hidden';
    if (gap) document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + gap}px`;
    return () => { modal?.close(); root.style.overflow = previous; document.body.style.paddingRight = padding; };
  }, [open, mobile]);
  const close = () => {
    if (mobile) { fadeExitShell(dialog.current); dialog.current?.close(); setOpen(false); }
    else popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (next: string) => { close(); onNavigate(next, mobile ? 'month' : view); };
  if (mobile) return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open}
      aria-label={t('chooseDate', { date: heading })} className={styles.mobileTrigger} data-calendar-picker="mobile"
      onClick={() => { onOpen(); dialog.current?.showModal(); setOpen(true); }}>
      {heading}<CaretDown size={14} {...icon} />
    </button>
    <dialog ref={dialog} className={`${styles.picker} ${styles.modal}`} aria-labelledby={id}
      onPointerDown={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        backdropPress.current = event.target === event.currentTarget &&
          (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
      }}
      onPointerCancel={() => { backdropPress.current = false; }}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
        if (backdropPress.current && event.target === event.currentTarget && outside) close();
        backdropPress.current = false;
      }}
      onCancel={event => { event.preventDefault(); close(); }}>
      <div className={styles.modalTitle}>
        <h2 id={id} tabIndex={-1} autoFocus>{t('chooseMonth')}</h2>
        <button type="button" aria-label={closeLabel} title={closeLabel} onClick={close}><X size={20} {...icon} /></button>
      </div>
      {open && <PeriodScroller date={date} view="month" today={today} choose={choose} focusYear={false} />}
    </dialog>
  </>;
  return <>
    <button ref={trigger} type="button" popoverTarget={id} aria-haspopup="dialog" aria-expanded={open}
      aria-label={t('chooseDate', { date: heading })} className={styles.trigger}>
      {heading}<CaretDown size={14} className={styles.desktopIcon} {...icon} />
    </button>
    <div ref={popup} id={id} popover="auto" role="dialog" aria-label={t('title')} className={styles.picker}
      onBeforeToggle={event => {
        if (event.newState !== 'open') { fadeExitShell(event.currentTarget); return; }
        onOpen();
        const rect = trigger.current!.getBoundingClientRect(), el = event.currentTarget;
        el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 344))}px`;
        el.style.top = `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 440))}px`;
      }}
      onToggle={event => setOpen(event.newState === 'open')}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault(); popup.current?.hidePopover(); trigger.current?.focus({ preventScroll: true });
        }
      }}>
      {open && <PeriodScroller key={`${date}:${view}`} date={date} view={view} today={today} choose={choose} />}
    </div>
  </>;
}

function PeriodScroller({ date, view, today, choose, focusYear = true, close }: { date: string; view: View; today: string; choose: (date: string) => void; focusYear?: boolean; close?: () => void }) {
  const t = useTranslations('ScheduleNavigation'), locale = useLocale();
  const closeLabel = useTranslations('ScheduleCalendar')('close');
  const selectedWeek = calendarDates(date, 'week').from;
  const initialMonth = (view === 'week' ? selectedWeek : date).slice(0, 7);
  const indexFor = (month: string) => view === 'month' ? Number(month.slice(0, 4)) : monthIndex(month);
  const first = view === 'month' ? 1900 : 1900 * 12, last = view === 'month' ? 9999 : 9999 * 12 + 11;
  const chunk = view === 'month' ? 2 : 6;
  const windowAround = (index: number) => ({ start: Math.max(first, index - chunk), end: Math.min(last, index + chunk) });
  const [range, setRange] = useState(() => windowAround(indexFor(initialMonth)));
  const [month, setMonth] = useState(initialMonth), [year, setYear] = useState(initialMonth.slice(0, 4));
  const [focusKey, setFocusKey] = useState(view === 'month' ? date.slice(0, 7) : selectedWeek);
  const viewport = useRef<HTMLDivElement>(null), yearInput = useRef<HTMLInputElement>(null);
  const position = useRef<{ index: number; offset?: number; selected?: boolean } | null>({ index: indexFor(initialMonth), selected: true });
  const format = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(day + 'T12:00Z'));
  const topOf = (element: HTMLElement, scroller: HTMLElement) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  useLayoutEffect(() => {
    const scroller = viewport.current, pending = position.current;
    if (!scroller || !pending) return;
    const section = scroller.querySelector<HTMLElement>(`[data-period-section="${pending.index}"]`);
    if (section) {
      const selected = pending.selected && (view === 'week' || !focusYear) ? section.querySelector<HTMLElement>('[aria-pressed="true"]') : null;
      const top = selected && view === 'month'
        ? Math.max(topOf(section, scroller), topOf(selected, scroller) + selected.offsetHeight - scroller.clientHeight + 18)
        : topOf(selected ?? section, scroller) - (pending.offset ?? (selected ? 56 : 0));
      scroller.scrollTo({ top, behavior: 'instant' });
    }
    position.current = null;
  }, [range, view, focusYear]);
  useEffect(() => { if (focusYear) yearInput.current?.focus({ preventScroll: true }); }, [focusYear]);
  function jump(next: string) {
    const index = indexFor(next);
    if (index < first || index > last) return;
    setMonth(next); setYear(next.slice(0, 4));
    setFocusKey(view === 'month' ? next : monthWeeks(next).find(week => week[0].slice(0, 7) === next)![0]);
    position.current = { index }; setRange(windowAround(index));
  }
  function move(delta: number) {
    const index = indexFor(month) + delta;
    if (index >= first && index <= last) jump(view === 'month' ? `${index}${month.slice(4)}` : monthKey(index));
  }
  function onScroll() {
    const scroller = viewport.current;
    if (!scroller || position.current) return;
    const sections = [...scroller.querySelectorAll<HTMLElement>('[data-period-section]')];
    const guide = scroller.getBoundingClientRect().top + Math.min(80, scroller.clientHeight / 3);
    const active = sections.filter(section => section.getBoundingClientRect().top <= guide).at(-1) ?? sections[0];
    if (!active) return;
    const index = Number(active.dataset.periodSection), current = view === 'month' ? `${index}${month.slice(4)}` : monthKey(index);
    setMonth(current); setYear(current.slice(0, 4));
    if (scroller.scrollTop < 180 && range.start > first) {
      position.current = { index, offset: topOf(active, scroller) - scroller.scrollTop };
      setRange(previous => ({ ...previous, start: Math.max(first, previous.start - chunk) }));
    } else if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 180 && range.end < last) {
      setRange(previous => ({ ...previous, end: Math.min(last, previous.end + chunk) }));
    }
  }
  return <>
    <header className={styles.header}>
      <button type="button" aria-label={t(view === 'month' ? 'previousYear' : 'previousMonth')} title={t(view === 'month' ? 'previousYear' : 'previousMonth')} onClick={() => move(-1)}><ArrowLeft size={16} {...icon} /></button>
      <div className={styles.periodHeading}>
        {view === 'week' && <select aria-label={t('month')} value={month.slice(5)} onChange={event => jump(month.slice(0, 5) + event.target.value)}>
          {months.map(m => <option key={m} value={m}>{format(`2024-${m}-01`, { month: 'short' })}</option>)}
        </select>}
        <input ref={yearInput} type="number" aria-label={t('year')} min={1900} max={9999} value={year}
          onChange={event => { const text = event.target.value; setYear(text); const value = Number(text); if (Number.isInteger(value) && value >= 1900 && value <= 9999) jump(`${value}${month.slice(4)}`); }}
          onBlur={() => setYear(month.slice(0, 4))} />
      </div>
      <button type="button" aria-label={t(view === 'month' ? 'nextYear' : 'nextMonth')} title={t(view === 'month' ? 'nextYear' : 'nextMonth')} onClick={() => move(1)}><ArrowRight size={16} {...icon} /></button>
    </header>
    <div className={styles.scrollBlend}>
      <div ref={viewport} className={styles.viewport} data-period-scroll={view} onScroll={onScroll}
        onKeyDown={event => {
          const scroller = event.currentTarget, buttons = [...scroller.querySelectorAll<HTMLButtonElement>('button[data-period]')];
          const current = buttons.indexOf(event.target as HTMLButtonElement);
          if (current < 0) return;
          const delta = event.key === 'ArrowDown' ? (view === 'month' ? 3 : 1) : event.key === 'ArrowUp' ? (view === 'month' ? -3 : -1) : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (delta) { event.preventDefault(); buttons[Math.max(0, Math.min(buttons.length - 1, current + delta))]?.focus({ preventScroll: true });
            const target = buttons[Math.max(0, Math.min(buttons.length - 1, current + delta))];
            const top = topOf(target, scroller);
            if (top < scroller.scrollTop + 20 || top + target.offsetHeight > scroller.scrollTop + scroller.clientHeight - 20)
              scroller.scrollTo({ top: top - 40, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          }
        }}>
        {Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i).map(index => {
          const key = view === 'month' ? String(index) : monthKey(index);
          return <section key={key} data-period-section={index} className={styles.section} aria-label={view === 'month' ? key : format(key + '-01', { month: 'short', year: 'numeric' })}>
            {view === 'month' ? <><h3 className={styles.separator} data-year-break style={key === year ? { visibility: 'hidden' } : undefined} aria-hidden={key === year}>{key}</h3><div className={styles.months}>
              {months.map(m => { const period = `${key}-${m}`; return <button key={m} type="button" data-period={period} tabIndex={focusKey === period ? 0 : -1} onFocus={() => setFocusKey(period)}
                aria-label={format(period + '-01', { month: 'long', year: 'numeric' })} aria-pressed={date.slice(0, 7) === period}
                onClick={() => choose(period + '-01')}>{format(period + '-01', { month: 'short' })}</button>; })}
            </div></> : <>
              <h3 className={styles.separator} data-year-break={key.endsWith('-01') || undefined}>{format(key + '-01', { month: 'short', year: 'numeric' })}</h3>
              <div className={styles.weeks}>{monthWeeks(key).filter(week => week[0].slice(0, 7) === key).map(week => <button key={week[0]} type="button" data-period={week[0]} tabIndex={focusKey === week[0] ? 0 : -1} onFocus={() => setFocusKey(week[0])}
                aria-label={t('weekLabel', { week: isoWeek(week[0]), date: format(week[0], { day: 'numeric', month: 'long', year: 'numeric' }) })}
                aria-pressed={selectedWeek === week[0]} onClick={() => choose(week[0])}>
                <span>{t('weekNumber', { week: isoWeek(week[0]) })}</span><span className={styles.range}>{format(week[0], { day: 'numeric', month: 'short' })} – {format(week[6], { day: 'numeric', month: 'short' })}</span>
              </button>)}</div>
            </>}
          </section>;
        })}
      </div>
    </div>
    <footer><button type="button" onClick={() => choose(today)}>{t(view === 'month' ? 'thisMonth' : 'thisWeek')}</button>{close && <button type="button" className={styles.close} onClick={close}>{closeLabel}</button>}</footer>
  </>;
}
