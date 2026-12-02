'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CaretDown } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { clearExitShells, fadeExitShell } from './exit-shell';
import styles from './calendar-month-dial.module.css';

const indexOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const keyOf = (month: number) => `${Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}-01`;
const first = 1900 * 12, last = 9999 * 12 + 11;
const clamp = (value: number) => Math.max(first, Math.min(last - 5, value));

/** Browsing is local. Only a deliberate tap or keyboard activation changes the calendar. */
export function CalendarMonthDial({ date, heading, today, onOpen, onNavigate }: {
  date: string; heading: string; today: string; onOpen: () => void;
  onNavigate: (date: string, view: 'month' | 'week') => void;
}) {
  const t = useTranslations('ScheduleNavigation'), locale = useLocale(), id = useId();
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; start: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);
  const focusMonth = useRef<number | null>(null);
  const selected = indexOf(date), current = indexOf(today);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = openedFor === date;
  const setOpen = (value: boolean) => setOpenedFor(value ? date : null);
  const [start, setStart] = useState(() => clamp(selected - 2));
  const [focused, setFocused] = useState(selected), [dragging, setDragging] = useState(false);
  const format = (month: number, long = false) => new Intl.DateTimeFormat(locale, {
    month: long ? 'long' : 'short', ...(long ? { year: 'numeric' as const } : {}), timeZone: 'UTC',
  }).format(new Date(`${keyOf(month)}T12:00:00Z`));
  const close = useCallback((restore = true) => {
    fadeExitShell(panel.current);
    setOpenedFor(null); gesture.current = null; setDragging(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }, []);
  function choose(month: number, day = keyOf(month)) { close(); onNavigate(day, 'month'); }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open, close]);
  useEffect(() => {
    if (focusMonth.current === null) return;
    ruler.current?.querySelector<HTMLButtonElement>(`[data-month="${focusMonth.current}"]`)?.focus({ preventScroll: true });
    focusMonth.current = null;
  }, [start, focused]);
  const monthLength = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const todayPosition = current + (Number(today.slice(8, 10)) - 1) / monthLength;
  const yearFrom = Math.floor(start / 12), yearTo = Math.floor((start + 5.99) / 12);
  return <>
    <button ref={trigger} type="button" className={styles.trigger} data-calendar-picker="mobile"
      aria-label={t('chooseDate', { date: heading })} aria-expanded={open} aria-controls={id}
      onClick={() => { if (open) close(); else { clearExitShells(); onOpen(); setStart(clamp(selected - 2)); setFocused(selected); suppressClick.current = false; setOpen(true); } }}>
      {heading}<CaretDown size={14} {...icon} />
    </button>
    <div ref={panel} id={id} className={styles.disclosure} data-open={open || undefined} inert={!open}
      onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter') event.preventDefault(); }}>
      <div className={styles.clip}>
        {open && <section className={styles.panel} aria-label={t('chooseMonth')} data-month-dial>
          <div className={styles.meta}><span>{yearFrom === yearTo ? yearFrom : `${yearFrom} — ${yearTo}`}</span>
            <button type="button" onClick={() => choose(current, today)}>{t('dialToday')}</button>
          </div>
          <div ref={ruler} className={styles.ruler} aria-label={t('dialBrowse')} data-dragging={dragging || undefined}
            onPointerDown={event => {
              if (event.button !== 0) return;
              suppressClick.current = false;
              gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start, dragging: false };
            }}
            onPointerMove={event => {
              const g = gesture.current;
              if (!g || g.id !== event.pointerId) return;
              const dx = event.clientX - g.x, dy = event.clientY - g.y;
              if (!g.dragging && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) { gesture.current = null; return; }
              if (Math.abs(dx) > 7) {
                g.dragging = true; suppressClick.current = true; setDragging(true);
                event.currentTarget.setPointerCapture(event.pointerId);
                setStart(clamp(g.start - dx / (event.currentTarget.clientWidth / 6)));
              }
            }}
            onPointerUp={() => {
              if (gesture.current?.dragging) { const next = Math.round(start); setStart(next); setFocused(value => value >= next && value < next + 6 ? value : next + 2); setDragging(false); }
              gesture.current = null;
            }}
            onPointerCancel={() => { if (gesture.current) setStart(gesture.current.start); gesture.current = null; setDragging(false); }}
            onKeyDown={event => {
              const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-month]');
              if (!button) return;
              const month = Number(button.dataset.month);
              const next = event.key === 'ArrowRight' ? month + 1 : event.key === 'ArrowLeft' ? month - 1 : event.key === 'PageDown' ? month + 12 : event.key === 'PageUp' ? month - 12 : event.key === 'Home' ? current : null;
              if (next === null) { suppressClick.current = false; return; }
              event.preventDefault(); suppressClick.current = false;
              const bounded = Math.max(first, Math.min(last, next));
              focusMonth.current = bounded; setFocused(bounded);
              if (bounded < start || bounded >= start + 6) setStart(clamp(bounded - 2));
            }}>
            <div className={styles.area} aria-hidden style={{ left: `${(selected - start) / 6 * 100}%` }} />
            {Array.from({ length: 8 }, (_, offset) => Math.floor(start) - 1 + offset).filter(month => month >= first && month <= last).map(month => <div key={month} className={styles.month} style={{ left: `${(month - start) / 6 * 100}%` }}>
              <span className={styles.ticks} aria-hidden><i /></span>
              <button type="button" className={styles.monthButton} data-month={month} data-period={keyOf(month).slice(0, 7)}
                aria-label={format(month, true)} aria-pressed={month === selected}
                tabIndex={month === focused ? 0 : -1}
                onFocus={() => setFocused(month)} onClick={() => { if (!suppressClick.current) choose(month); }}>{format(month)}</button>
            </div>)}
            {todayPosition >= start && todayPosition < start + 6 && <span className={styles.today} aria-hidden style={{ left: `${(todayPosition - start) / 6 * 100}%` }} />}
          </div>
          <span className="sr-only" aria-live="polite">{!dragging && `${format(Math.floor(start), true)} — ${format(Math.floor(start) + 5, true)}`}</span>
        </section>}
      </div>
    </div>
  </>;
}
