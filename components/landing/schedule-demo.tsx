'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowCounterClockwise, CalendarSlash, Check, HandPalm, MagicWand, PaperPlaneTilt, Plus, Warning } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './schedule-demo.module.css';

type Stage = 'open' | 'pick' | 'warning' | 'fill' | 'publish' | 'confirm' | 'done';
type Cell = 'assigned' | 'offered' | 'dayOff' | 'open' | 'empty';
const initial: Cell[] = [
  'assigned', 'assigned', 'offered', 'assigned', 'open', 'dayOff', 'empty',
  'assigned', 'dayOff', 'assigned', 'assigned', 'assigned', 'empty', 'empty',
  'dayOff', 'assigned', 'assigned', 'empty', 'empty', 'assigned', 'empty',
  'empty', 'assigned', 'dayOff', 'assigned', 'empty', 'empty', 'assigned',
];
const people = ['Liis', 'Jaan', 'Mari', 'Anne'];
const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const roles = ['roleBarista', 'roleKitchen', 'roleBarista', 'roleService'] as const;

/** A fictional guided example; every interaction stays in this component. */
export function ScheduleDemo({ registerPath }: { registerPath: string }) {
  const t = useTranslations('LandingDemo');
  const [ready, setReady] = useState(false), [inView, setInView] = useState(false);
  const [stage, setStage] = useState<Stage>('open');
  const [cells, setCells] = useState<Cell[]>(initial);
  const [business, setBusiness] = useState('');
  const [selected, setSelected] = useState(4), [chosen, setChosen] = useState(0);
  const [feedback, setFeedback] = useState('');
  const root = useRef<HTMLElement>(null), cancelButton = useRef<HTMLButtonElement>(null), publishButton = useRef<HTMLButtonElement>(null), resetButton = useRef<HTMLButtonElement>(null);
  const pickButton = useRef<HTMLButtonElement>(null), fixButton = useRef<HTMLButtonElement>(null), fillButton = useRef<HTMLButtonElement>(null), ctaLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    setReady(true);
    const el = root.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0.1 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (stage === 'confirm') cancelButton.current?.focus(); }, [stage]);
  const stateLabel = (state: Cell) => state === 'assigned' ? '08–16' : state === 'dayOff' ? t('dayOffShort') : state === 'offered' ? t('offeredShort') : state === 'empty' ? '—' : t(state);
  const cellLabel = (index: number, state: Cell) => t('cellLabel', { person: people[Math.floor(index / 7)], day: t(days[index % 7]), visible: stateLabel(state), state: state === 'empty' ? t('empty') : t(state) });
  function chooseCell(index: number) {
    setSelected(index);
    if (cells[index] === 'open' && stage === 'open') { setStage('pick'); setFeedback(t('stepPick')); requestAnimationFrame(() => pickButton.current?.focus()); }
    else setFeedback(cellLabel(index, cells[index]));
  }
  function choosePerson(person: number) { setChosen(person); setStage('warning'); setFeedback(t('stepWarning')); requestAnimationFrame(() => fixButton.current?.focus()); }
  function fix() {
    const target = (chosen === 0 ? 2 : 0) * 7 + selected % 7;
    setCells(previous => previous.map((cell, index) => index === target ? 'assigned' : index === selected ? 'empty' : cell));
    setStage('fill'); setFeedback(t('stepFill')); requestAnimationFrame(() => fillButton.current?.focus());
  }
  function fill() {
    setCells(previous => previous.map((cell, index) => cell === 'empty' && index % 7 < 5 ? 'assigned' : cell));
    setStage('publish'); setFeedback(t('stepPublish')); requestAnimationFrame(() => publishButton.current?.focus());
  }
  function reset() { setCells(initial); setStage('open'); setSelected(4); setFeedback(''); }
  const businessName = business.trim();
  const accountHref = businessName ? `${registerPath}?${new URLSearchParams({ business: businessName })}` : registerPath;

  return <section ref={root} className={styles.demo} aria-label={t('title')} data-demo-visible={inView}>
    <header className={styles.header}>
      <label><span className="sr-only">{t('businessLabel')}</span><input value={business} maxLength={200} onChange={event => setBusiness(event.target.value)} placeholder={t('businessPlaceholder')} /></label>
      <button type="button" ref={resetButton} className={styles.chip} disabled={!ready} onClick={reset}><ArrowCounterClockwise size={17} {...icon} />{t('resetShort')}</button>
    </header>
    <div className={styles.workspace}>
      <div className={styles.schedule}>
        <div className={styles.tableWrap}><table className={styles.calendar}>
          <caption className="sr-only">{t('calendar')}</caption>
          <thead><tr><th scope="col">{t('team')}</th>{days.map(day => <th scope="col" key={day}>{t(day)}</th>)}</tr></thead>
          <tbody>{people.map((person, row) => <tr key={person}>
            <th scope="row"><span>{person}</span><small>{t(roles[row])}</small></th>
            {days.map((day, col) => {
              const index = row * 7 + col, state = cells[index], label = cellLabel(index, state);
              return <td key={day}><button type="button" className={styles.cell} data-state={state} data-guide={stage === 'open' && index === 4} data-filled={stage === 'publish' && initial[index] === 'empty' && state === 'assigned'} aria-label={label} title={label} disabled={!ready} onClick={() => chooseCell(index)}>
                <span className={styles.cellContent}>{state === 'open' ? <><Plus size={15} {...icon} /><span>{t('open')}</span></> : state === 'offered' ? <><HandPalm size={15} {...icon} /><span>{t('offeredShort')}</span></> : state === 'dayOff' ? <><CalendarSlash size={15} {...icon} /><span>{t('dayOffShort')}</span></> : state === 'empty' ? <span>—</span> : <span className={styles.time}>08–16</span>}</span>
              </button></td>;
            })}
          </tr>)}</tbody>
        </table></div>
        {stage === 'pick' && <div className={styles.choice} role="group" aria-label={t('pickPerson')}>
          <button type="button" ref={pickButton} data-guide onClick={() => choosePerson(0)}>{t('chooseLiis')}</button><button type="button" onClick={() => choosePerson(2)}>{t('chooseMari')}</button>
        </div>}
        {stage === 'warning' && <div className={styles.warning} role="alert"><Warning size={18} {...icon} /><span>{t('overHours')}</span><button type="button" ref={fixButton} data-guide onClick={fix}>{t('fixWarning')}</button></div>}
        <div className={styles.toolbar}>
          <button type="button" ref={fillButton} className={styles.chip} data-guide={stage === 'fill'} disabled={!ready || stage !== 'fill'} onClick={fill}><MagicWand size={17} {...icon} />{t('autoFill')}</button>
          <button type="button" ref={publishButton} className={`${styles.chip} ${styles.primary}`} data-guide={stage === 'publish'} disabled={!ready || stage !== 'publish'} onClick={() => { setStage('confirm'); setFeedback(t('confirmQuestion')); }}><PaperPlaneTilt size={17} {...icon} />{t('publishShort')}</button>
        </div>
        <div className={styles.confirm} data-open={stage === 'confirm'} inert={stage !== 'confirm'} aria-hidden={stage !== 'confirm'}>
          <span>{t('confirmQuestion')}</span><button type="button" ref={cancelButton} onClick={() => { setStage('publish'); setFeedback(t('stepPublish')); requestAnimationFrame(() => publishButton.current?.focus()); }}>{t('cancel')}</button><button type="button" className={styles.primary} data-guide={stage === 'confirm'} onClick={() => { setStage('done'); setFeedback(t('stepDone')); requestAnimationFrame(() => ctaLink.current?.focus()); }}>{t('confirm')}</button>
        </div>
      </div>
      <aside className={styles.phone} aria-label={t('phoneTitle')}>
        <div className={styles.phoneTop}><span>9:41</span><span aria-hidden>•••</span></div>
        <strong>{stage === 'done' ? people[chosen === 0 ? 2 : 0] : t('phoneTitle')}</strong>
        <div className={styles.phoneShift}>{stage === 'done' ? <><span>{t('fridayLong')}</span><b>08:00–16:00</b><small>{t('roleBarista')}</small></> : <span aria-hidden>—</span>}</div>
        <div className={styles.toast} data-open={stage === 'done'} aria-hidden={stage !== 'done'}><Check size={16} {...icon} /><span>{t('pushToast')}</span></div>
        <a ref={ctaLink} href={accountHref} className={styles.cta} data-open={stage === 'done'} data-guide={stage === 'done'} inert={stage !== 'done'} aria-hidden={stage !== 'done'}>{t('makeSchedule')}</a>
      </aside>
    </div>
    <p className="sr-only" role="status">{feedback}</p>
    <noscript><p className={styles.noscript}>{t('javascript')}</p></noscript>
  </section>;
}
