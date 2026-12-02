'use client';

import { useEffect, useState, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ArrowRight } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './calendar-workspace.module.css';

type Props = { scroller: RefObject<HTMLDivElement | null>; date: string; today: string };
/** Observe scroll geometry in small leaves, without rerendering the roster. */
function useVisibleDates({ scroller, date, today }: Props) {
  const [visible, setVisible] = useState({ todayVisible: false, todayBefore: false, todayLoaded: false });
  useEffect(() => {
    const grid = scroller.current;
    if (!grid) return;
    let frame = 0;
    const measure = () => {
      const left = grid.querySelector('th')?.getBoundingClientRect().right ?? 0;
      const right = grid.getBoundingClientRect().left + grid.clientLeft + grid.clientWidth;
      const columns = [...grid.querySelectorAll<HTMLElement>('thead th[data-day]')];
      const current = columns.find(cell => cell.dataset.day === today)?.getBoundingClientRect();
      const next = { todayVisible: !!current && current.left >= left - 1 && current.right <= right + 1, todayBefore: !!current && current.left < left - 1, todayLoaded: !!current };
      setVisible(previous => previous.todayVisible === next.todayVisible && previous.todayBefore === next.todayBefore && previous.todayLoaded === next.todayLoaded ? previous : next);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    if (grid.firstElementChild) observer.observe(grid.firstElementChild);
    grid.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); grid.removeEventListener('scroll', schedule); };
  }, [scroller, date, today]);
  return visible;
}

export function CalendarTodayAction(props: Props & { onToday: () => void }) {
  const t = useTranslations('ScheduleCalendar');
  const visible = useVisibleDates(props);
  // An arrow only while today is in the loaded weeks, so Today scrolls rather than navigates.
  const loaded = visible.todayLoaded;
  const before = visible.todayBefore;
  return <span className={styles.todaySlot}>
    <button className={styles.todayAction} style={{ visibility: visible.todayVisible ? 'hidden' : 'visible' }}
      aria-label={t('todayAction')} onClick={props.onToday}>
      {loaded && before && <ArrowLeft size={12} {...icon} />}{t('todayAction')}
      {loaded && !before && <ArrowRight size={12} {...icon} />}
    </button>
  </span>;
}
