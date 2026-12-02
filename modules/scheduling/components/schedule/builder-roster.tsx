'use client';

import { AssignmentChoices } from './assignment-choices';
import { openingChoices } from '../../server/opening-choices';
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { CaretLeft, CaretRight, PushPin, WarningCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { dayFormat } from '@/lib/i18n/dates';
import type { GridDay, GridShift, ScheduleGridView } from '../../server/grid';
import { builderDates, builderDayContext, builderGroups, type BuilderAvailability, type BuilderPerson } from '../../server/builder-view';
import { scheduleHref, scheduleView } from '../../server/schedule-view';
import { useShiftPanel } from './shift-panel';
import styles from './builder-roster.module.css';

type Selection = { row: string; date: string; shifts: GridShift[]; employeeId?: string; name: string };

/** Interactive desktop leaf; all writes still pass through the existing shift panel. */
export function BuilderRoster({ grid, period, people, roles, query, availability, today, editable, idle = false, periodLabel, weekLabel }: {
  grid: ScheduleGridView;
  period: { id: string; startDate: string; endDate: string };
  people: BuilderPerson[] | null;
  roles: { id: string; name: string }[];
  query: { date?: string; view?: string; shift?: string };
  availability: BuilderAvailability[] | null;
  today: string;
  editable: boolean;
  /** Nothing generated yet: an empty state, not a roster of dashes. */
  idle?: boolean;
  periodLabel: string;
  weekLabel: string;
}) {
  const t = useTranslations('ScheduleBuilder');
  const quick = useTranslations('ScheduleAssignment');
  const [assigning, setAssigning] = useState(false);
  const [assignedName, setAssignedName] = useState<string | null>(null);
  const locale = useLocale();
  const router = useRouter();
  const path = usePathname();
  const panel = useShiftPanel();
  const [filter, setFilter] = useState('all');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const picker = useRef<HTMLDialogElement>(null);
  const table = useRef<HTMLTableElement>(null);
  // A period of under ten days fits one week row; a month view of it is mostly out-of-period columns.
  const shortPeriod = (Date.parse(`${period.endDate}T00:00:00Z`) - Date.parse(`${period.startDate}T00:00:00Z`)) / 86_400_000 + 1 < 10;
  const view = useMemo(() => scheduleView(grid, period, { ...query, view: query.view ?? (shortPeriod ? 'week' : 'month') }, today), [grid, period, query, today, shortPeriod]);
  const days = useMemo(() => view.view === 'week' ? view.week : builderDates(view.month, view.date.slice(0,7)), [view]);
  const { roles: allRoles, groups } = useMemo(() => builderGroups(people ?? [], view.shifts, roles, filter, locale), [people, view.shifts, roles, filter, locale]);
  const marks = useMemo(() => new Map((availability ?? []).map(a => [a.employeeId, new Map(days.filter(d => d.inPeriod).map(d => [d.date, builderDayContext(a, d.date, grid.timeZone)]))])), [availability, days, grid.timeZone]);
  const rows = groups.flatMap(g => [`open:${g.id}`, ...g.people.map(p => p.id)]);
  const format = (date: string, opts: Intl.DateTimeFormatOptions) => dayFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
  const fullDate = (date: string) => format(date, { weekday: 'long', day: 'numeric', month: 'long' });
  const heading = view.view === 'month' ? format(view.date, { month: 'long', year: 'numeric' }) : weekLabel;
  const scoped = days.flatMap(d => d.shifts).filter(s => filter === 'all' || s.roleId === filter);
  const scope = t('scope', { range: periodLabel });
  const first = `${rows[0]}:${days.find(d => d.inPeriod)?.date ?? days[0]?.date}`;
  const activeKey = active && rows.some(r => days.some(d => `${r}:${d.date}` === active)) ? active : first;

  function focus(row: string, date: string) {
    const key = `${row}:${date}`;setActive(key);
    const cell = table.current?.querySelector<HTMLButtonElement>(`[data-builder-cell="${CSS.escape(key)}"]`);
    cell?.focus({ preventScroll: true });cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  useEffect(() => {
    function enterCalendar(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.key.toLowerCase() !== 's') return;
      const origin = event.target;
      if (origin instanceof HTMLElement && (origin.isContentEditable || origin.closest('input, textarea, select, [role="textbox"], [role="combobox"], [role="menu"]'))) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      const target = table.current?.querySelector<HTMLButtonElement>('[data-builder-cell][tabindex="0"]');
      // The desktop roster is mounted but hidden on phones. Never move focus into it.
      if (!target?.getClientRects().length) return;
      event.preventDefault();
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    window.addEventListener('keydown', enterCalendar);
    return () => window.removeEventListener('keydown', enterCalendar);
  }, []);
  function keys(event: KeyboardEvent<HTMLButtonElement>, row: string, date: string) {
    let r = rows.indexOf(row), d = days.findIndex(x => x.date === date);
    if (event.key === 'ArrowRight') d++; else if (event.key === 'ArrowLeft') d--; else if (event.key === 'ArrowDown') r++; else if (event.key === 'ArrowUp') r--;
    else if (event.key === 'Home') d=0; else if (event.key === 'End') d=days.length-1; else return;
    event.preventDefault();focus(rows[Math.max(0,Math.min(rows.length-1,r))], days[Math.max(0,Math.min(days.length-1,d))].date);
  }
  function select(row: string, day: GridDay, shifts: GridShift[], name: string, employeeId?: string) {
    setAssignedName(null);
    setActive(`${row}:${day.date}`);
    if (shifts.length === 1 && (!employeeId || !shifts[0].isOpen)) { panel.open(shifts[0], undefined, view.view);return; }
    setSelection({ row, date: day.date, shifts, name, employeeId });picker.current?.showModal();
  }
  function choose(shift: GridShift) {
    picker.current?.close();panel.open(shift, selection?.employeeId, view.view);
  }
  function cell(row: string, day: GridDay, employeeId?: string, name = '', groupRoleId?: string) {
    const own = day.shifts.filter(s => employeeId ? s.employeeId === employeeId : s.isOpen && s.roleId === row.slice(5));
    const employee = people?.find(p => p.id === employeeId);
    const choices = employeeId && own.length===0 && editable ? day.shifts.filter(s => s.isOpen && employee?.roleIds?.includes(s.roleId)) : own;
    const context = employeeId ? marks.get(employeeId)?.get(day.date) : undefined;
    const key = `${row}:${day.date}`;
    const markedAvailable = context?.state === 'available' ? t('employeeMarkedAvailable') : undefined;
    // The visible `+1` for a shift ending the next day must also be in the
    // accessible name, or axe's label-content-name-mismatch fails the cell.
    const contents = employeeId ? own.length ? own.map(s => `${s.startTime}–${s.endTime}${s.endsNextDay ? ' +1' : ''} · ${s.roleName}`).join(', ') : context?.state ? t(context.state) : t('empty') : t('openCount', { count: own.length });
    return <td key={key} className={!day.inPeriod ? styles.outside : undefined}>
      <button type="button" data-builder-cell={key} data-shift-id={own.length === 1 ? own[0].id : undefined}
        title={markedAvailable} aria-description={markedAvailable}
        tabIndex={key===activeKey?0:-1} onKeyDown={e=>keys(e,row,day.date)} onFocus={()=>setActive(key)}
        onClick={()=>select(row,day,choices,name,employeeId)} aria-label={`${name}, ${fullDate(day.date)}: ${contents}${context?.pending ? `. ${t('pending')}` : ''}`}
        className={`${styles.cell} ${context?.state==='leave'||context?.state==='unavailable'?styles.unavailable:''}`}>
        {employeeId ? <>
          {own.length>0 ? own.map(s=><span key={s.id} className={styles.shift} title={s.roleName}>
            <span className="font-mono tabular-nums">{s.startTime}<br/>–{s.endTime}{s.endsNextDay?' +1':''}</span>
            {s.isManualOverride&&<PushPin size={11} {...icon} className="mx-auto"/>}
            {s.roleId !== groupRoleId && <span className={styles.roleName}>{s.roleName}</span>}
          </span>) : context?.state ? <span className={styles.context}>{t(context.state)}</span> : <span className={styles.empty}>+</span>}
          {context?.pending && <span className={styles.pending}>{t('pendingShort')}</span>}
          {own.length>0 && context?.state && <span className={styles.context}>{t(context.state)}</span>}
        </> : own.length>0 ? <span className={styles.open}>{t('openCount', { count: own.length })}</span> : <span className="text-zinc-500">—</span>}
      </button>
    </td>;
  }
  const selectedContext = selection?.employeeId ? marks.get(selection.employeeId)?.get(selection.date) : undefined;
  if (idle && view.shifts.length === 0) {
    return <section className={styles.root} data-scheduler-builder aria-label={t('title')}>
      <p className="rounded-lg border border-zinc-300 p-6 text-sm leading-6 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300">{t('noShiftsYet')}</p>
    </section>;
  }
  return <section className={styles.root} data-scheduler-builder aria-label={t('title')}>
    <div className={styles.toolbar}>
      <div className={styles.dates}>
        <button type="button" disabled={!view.previous} aria-label={t('previous')} onClick={()=>view.previous&&router.push(scheduleHref(path,view.view,view.previous),{scroll:false})}><CaretLeft size={18} {...icon}/></button>
        <h2>{heading}</h2>
        <button type="button" disabled={!view.next} aria-label={t('next')} onClick={()=>view.next&&router.push(scheduleHref(path,view.view,view.next),{scroll:false})}><CaretRight size={18} {...icon}/></button>
      </div>
      <span className={styles.summary}>{t('filled', { filled: scoped.filter(s=>!s.isOpen).length, total: scoped.length })}<span className="ml-2 text-amber-900 dark:text-amber-200">{t('openCount',{count:scoped.filter(s=>s.isOpen).length})}</span></span>
      <div className={styles.viewToggle} role="group" aria-label={t('view')}>
        {(['week', 'month'] as const).map(value => <button key={value} type="button" aria-pressed={view.view === value} onClick={() => router.push(scheduleHref(path, value, view.date), { scroll: false })}>{t(value)}</button>)}
      </div>
    </div>
    {(people===null||availability===null)&&<p role="status" className="text-sm">{t(people===null?'rosterUnavailable':'availabilityUnavailable')}</p>}
    <div className={styles.scroller}>
      <table ref={table} role="grid" aria-keyshortcuts="Alt+Shift+S" className={styles.table} aria-label={t('gridLabel')}>
        <caption className="sr-only">{scope}. {t('keyboard')}</caption>
        <thead><tr><th scope="col" className={`${styles.person} ${styles.filterHead}`}><label className={styles.roleFilter}><span className="sr-only">{t('roles')}</span><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">{t('allRoles')}</option>{allRoles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label></th>{days.map(d=><th scope="col" key={d.date} className={d.weekday>5?styles.weekend:undefined}><span>{format(d.date,{weekday:'short'})}</span><span aria-current={d.date===today?'date':undefined} className={`${styles.day} ${d.date===today?styles.today:''}`}>{Number(d.date.slice(8))}</span></th>)}</tr></thead>
        <tbody>{groups.map(g=><Fragment key={g.id}>
          <tr className={styles.group}><th scope="row" className={styles.person}><span>{g.name || t('otherRoles')}</span><span className={styles.openLabel}>{t('openPositions', { count: scoped.filter(s => s.isOpen && s.roleId === g.id).length })}</span></th>{days.map(d=>cell(`open:${g.id}`,d,undefined,g.name || t('otherRoles')))}</tr>
          {g.people.map(p=><tr key={p.id}><th scope="row" className={styles.person}><span>{p.name}</span><span className={styles.hours} title={t('periodHours')}>{t('hours',{hours:new Intl.NumberFormat(locale,{maximumFractionDigits:1}).format(p.hours)})}</span></th>{days.map(d=>cell(p.id,d,p.id,p.name,g.id))}</tr>)}
        </Fragment>)}</tbody>
      </table>
      {!groups.length&&<p className="p-4 text-sm">{t('noPeople')}</p>}
    </div>
    <div className={styles.footer}><span>{t('emptyHelp')}</span><span>{scope}</span><span>{t('keyboard')}</span></div>
    <p role="status" className="sr-only">{assignedName && quick('assigned', { name: assignedName })}</p>
    <dialog onCancel={event => { if (assigning) event.preventDefault(); }} ref={picker} aria-labelledby="builder-picker-title" className={styles.picker} onClose={()=>{ if (selection) focus(selection.row,selection.date); setSelection(null); }}>
      <div className="flex items-start justify-between gap-3"><h2 id="builder-picker-title" className="text-lg font-medium">{selection?.name}<span className="block text-sm font-normal">{selection&&fullDate(selection.date)}</span></h2><button type="button" disabled={assigning} onClick={()=>picker.current?.close()} aria-label={t('close')}><X size={20} {...icon}/></button></div>
      {selectedContext?.state&&<p className="my-3 text-sm">{t(selectedContext.state)}{selectedContext.windows?`: ${selectedContext.windows}`:''}</p>}
      {selectedContext?.pending&&<p className="my-3 text-sm text-amber-900 dark:text-amber-200"><WarningCircle size={16} {...icon} className="mr-1 inline"/>{t('pending')}</p>}
      <p className="my-3 text-sm">{selection?.shifts.length?selection.employeeId && editable && selection.shifts.every(s => s.isOpen) ? quick('choose') : t(selection.employeeId?'chooseShift':'chooseOpening'):t(editable?'noOpenPositions':'noShiftReadOnly')}</p>
      {editable && selection?.employeeId && selection.shifts.length > 0 && selection.shifts.every(s => s.isOpen)
        ? <AssignmentChoices key={`${selection.row}:${selection.date}`} periodId={period.id} shifts={selection.shifts} employeeId={selection.employeeId}
            onBusy={setAssigning} onDetails={choose} onAssigned={() => {
              setAssignedName(selection.name); picker.current?.close(); router.refresh();
            }} />
        : <div className="flex flex-col gap-2">{openingChoices(selection?.shifts ?? []).map(({ shift: s, count }) => <button key={s.id} type="button" className="rounded-md border border-zinc-400 p-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent" onClick={()=>choose(s)}><span className="font-mono">{s.startTime}–{s.endTime}{s.endsNextDay?' +1':''}</span> · {s.roleName}{s.isOpen && <span className="ml-2">{quick('open', { count })}</span>}</button>)}</div>}

      {editable&&selection&&panel.canCreate&&selection.date>=period.startDate&&selection.date<=period.endDate&&<button type="button" disabled={assigning} className="mt-4 text-sm underline underline-offset-4" onClick={()=>{picker.current?.close();panel.openNew(selection.date);}}>{quick('addPosition')}</button>}
    </dialog>
  </section>;
}
