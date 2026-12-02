'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { useDelayedFeedback } from './use-delayed-feedback';
import { UserSwitch } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass, labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-kit';
import type { DraftWarning } from '@/modules/scheduling/server/draft';
import type { GridShift } from '@/modules/scheduling/server/grid';
import type { ShiftPrecheck } from '@/modules/scheduling/server/precheck-read';
import { hasDailyRest } from '@/modules/scheduling/rules/daily-rest';
import { ineligibleBecause } from '@/modules/scheduling/rules/eligibility';
import { shiftHours } from '@/modules/scheduling/rules/interval';
import type { PrecheckResult } from '@/modules/scheduling/rules/precheck';

/**
 * The one person picker behind every "Assign" (QA ): the shift
 * panel's, and the calendar's for an opening that may not exist yet. One
 * policy: a clean assignment saves at once; one that breaks a rule, any rule,
 * saves only after the manager confirms every named rule. The server
 * refuses it without that acknowledgement, so this is the only way through.
 */

/** `DraftWarning` speaks the API's snake_case; the messages are the grid's. */
export const reasonOf: Record<DraftWarning | PrecheckResult, string> = {
  eligibility: 'eligibility',
  availability: 'availability',
  minor: 'minor',
  overlap: 'overlap',
  daily_rest: 'dailyRest',
  weekly_rest: 'weeklyRest',
  night_work: 'nightWork',
  max_hours: 'maxHours',
};

/** `leftAt`: when someone marked as left is gone, in epoch ms (ADR 0061); null or absent for everyone else. */
export type PickerPerson = { id: string; name: string; locationIds: string[]; roleIds: string[]; leftAt?: number | null };
/** The shift being filled. One that does not exist yet has no holder and is open. */
export type PickerShift = Pick<GridShift, 'roleId' | 'startsAt' | 'endsAt' | 'employeeId' | 'isOpen'>;

type Option = {
  id: string;
  name: string;
  /** This period's minutes, which order the list. */
  minutes: number;
  /** 0 breaks nothing known, 1 breaks a rule, 2 clashes with their own shift this period. */
  rank: number;
  disabled: boolean;
  label: 'optionCurrent' | 'optionHours' | 'optionBreaks' | 'optionDailyRest' | 'optionOverlap';
  rule?: PrecheckResult;
  time?: string;
};

/** Working minutes: the shift less its planned unpaid break (ADR 0059). */
export const minutesOf = (s: Pick<GridShift, 'startsAt' | 'endsAt' | 'breakMinutes'>) => shiftHours(s) * 60;

/**
 * Status before the choice (P9), from what the caller already read: the
 * eligibility rule the write checks (§3.4 step 1), a clash with the person's
 * other shifts this period, the server's first broken rule, daily rest when
 * only its hours are known, and their hours. A clash in the same
 * period is the one hard stop (`shift_overlap`), so that option is disabled
 * rather than left to fail; every other break stays selectable.
 */
export function assignOptions({ employees, locationId, shift, peers, check, minDailyRestHours, locale }: {
  employees: PickerPerson[];
  locationId: string;
  shift: PickerShift;
  /** The rest of the shift's period: the complete authorized snapshot, never just the visible week. */
  peers: GridShift[];
  check?: Pick<ShiftPrecheck, 'results' | 'candidates'> | null;
  minDailyRestHours?: number;
  locale: string;
}) {
  const options: Option[] = [];
  const ineligible: (PickerPerson & { why: 'location' | 'role' })[] = [];
  const minutes = new Map<string, number>();
  for (const s of [...peers, shift]) {
    if (s.employeeId) minutes.set(s.employeeId, (minutes.get(s.employeeId) ?? 0) + minutesOf(s));
  }
  const target = { start: new Date(shift.startsAt), end: new Date(shift.endsAt) };
  for (const person of employees) {
    // Gone by the shift's start: not a rule to assign anyway, so not offered at all (ADR 0061).
    if (person.leftAt != null && shift.startsAt >= person.leftAt) continue;
    const why = ineligibleBecause(person, { locationId, roleId: shift.roleId });
    if (why !== null) {
      ineligible.push({ ...person, why });
      continue;
    }
    const own = minutes.get(person.id) ?? 0;
    const base = { id: person.id, name: person.name, minutes: own, disabled: false };
    if (person.id === shift.employeeId) {
      options.push({ ...base, rank: 0, label: 'optionCurrent' });
      continue;
    }
    const theirs = peers.filter((s) => s.employeeId === person.id);
    const clash = theirs.find((s) => s.startsAt < shift.endsAt && shift.startsAt < s.endsAt);
    const broken = check?.results[person.id];
    if (clash) {
      options.push({ ...base, rank: 2, disabled: true, label: 'optionOverlap', rule: 'overlap', time: `${clash.startTime}–${clash.endTime}` });
    } else if (broken) {
      // An overlap reaching here is in another period, which the write allows.
      options.push({ ...base, rank: 1, rule: broken, label: 'optionBreaks' });
    } else if (broken === null) {
      options.push({ ...base, rank: 0, label: 'optionHours' });
    } else if (minDailyRestHours !== undefined && !hasDailyRest(
      target, theirs.map((s) => ({ start: new Date(s.startsAt), end: new Date(s.endsAt) })), minDailyRestHours,
    )) {
      options.push({ ...base, rank: 1, rule: 'daily_rest', label: 'optionDailyRest' });
    } else {
      options.push({ ...base, rank: 0, label: 'optionHours' });
    }
  }
  // Fewest hours first, the order the generator itself fills in (§3.4 step 7).
  options.sort((a, b) => a.rank - b.rank || a.minutes - b.minutes || a.name.localeCompare(b.name, locale));
  return { options, ineligible };
}

export function AssignPicker({
  id: selectId, employees, locationId, shift, peers, check, minDailyRestHours, initial = '', pending, refused, onAssign, onCancel, children,
}: {
  /** The person select's id; generated unless the host names it. */
  id?: string;
  employees: PickerPerson[];
  locationId: string;
  shift: PickerShift;
  peers: GridShift[];
  /** The server's rules check of this shift; null while unread or unavailable. */
  check: Pick<ShiftPrecheck, 'results' | 'rules' | 'candidates'> | null;
  minDailyRestHours?: number;
  initial?: string;
  pending: boolean;
  /**
   * Every rule the server named for the current choice: a refused assignment,
   * or its check before the first save. The host drops it on `onCancel`.
   */
  refused: DraftWarning[] | null;
  /** `acknowledge` lists the rules the manager confirmed breaking; empty for a first attempt. */
  onAssign: (employeeId: string, acknowledge: DraftWarning[]) => void;
  /** The choice changed or was withdrawn: whatever the server refused no longer applies. */
  onCancel?: () => void;
  /** Further actions beside Assign, such as leaving a filled shift open. */
  children?: ReactNode;
}) {
  const t = useTranslations('ScheduleGrid');
  const pendingFeedback = useDelayedFeedback(pending);
  const locale = useLocale();
  const generated = useId();
  const id = selectId ?? generated;
  const select = useRef<HTMLSelectElement>(null);
  const [choice, setChoice] = useState(initial);
  // The shift panel can learn a newer holder after it opened: a choice nobody touched follows it.
  const [initialFrom, setInitialFrom] = useState(initial);
  if (initial !== initialFrom) {
    setInitialFrom(initial);
    if (choice === initialFrom) setChoice(initial);
  }
  const [confirm, setConfirm] = useState<DraftWarning[] | null>(null);
  const hoursLabel = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const { options, ineligible } = assignOptions({ employees, locationId, shift, peers, check, minDailyRestHours, locale });
  const label = (o: Option) => {
    if (o.label === 'optionOverlap') return t('optionOverlap', { name: o.name, time: o.time ?? '' });
    if (o.label === 'optionBreaks') return t('optionBreaks', { name: o.name, rule: t(`rule_${reasonOf[o.rule!]}`) });
    return t(o.label, { name: o.name });
  };
  const selected = options.find((o) => o.id === choice);
  const chosen = selected?.id !== shift.employeeId ? selected : undefined;
  // The server returns the accounting-window total after assigning this shift.
  // It excludes the current holder; do not infer their hours from this period.
  const checkedHours = check?.candidates?.find((candidate) => candidate.id === choice)?.hoursAfter;
  const canReassign = choice !== '' && choice !== shift.employeeId && !selected?.disabled
    && (Boolean(selected) || ineligible.some((person) => person.id === choice));
  // The one-click shortcut for the common case: an open shift whose top choice
  // breaks nothing known. Anything ranked 1+ goes through the select below.
  const topPick = shift.isOpen && !choice ? options.find((o) => o.rank === 0) : undefined;
  // The server's word wins over what the check said before: it may name more.
  // Once the person holds the shift, the question has been answered.
  const asking = choice === shift.employeeId || chosen?.disabled ? null : refused ?? confirm;
  const rules = asking?.map((rule) => t(`reason_${reasonOf[rule]}`)).join(', ') ?? '';
  const warning = rules || (chosen?.rule ? t(`reason_${reasonOf[chosen.rule]}`) : '');

  // Rules the check already names are confirmed before any write; anything it
  // could not name (no check, a person outside it) is the server's to refuse.
  function assign(person: string) {
    const known = check?.rules?.[person];
    if (known?.length) setConfirm(known);
    else onAssign(person, []);
  }
  function choose(person: string) {
    setChoice(person);
    setConfirm(null);
    onCancel?.();
  }

  return (
    <>
      {topPick && (
        <button
          type="button"
          disabled={pending}
          data-primary-action data-assignment-action
          onClick={() => { setChoice(topPick.id); assign(topPick.id); }}
          aria-busy={pending}
          className={`${buttonClass} mb-3`}
        >
          {t(pendingFeedback ? 'editSaving' : 'editQuickAssign', { label: label(topPick) })}
        </button>
      )}
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className={labelClass}>{t('editPersonLabel')}</label>
        {checkedHours !== undefined && <span className="rounded-full bg-zinc-200 px-2 py-1 text-xs font-medium tabular-nums dark:bg-zinc-800">{t('editHoursBadge', { hours: hoursLabel.format(checkedHours) })}</span>}
      </div>
      <select
        ref={select}
        id={id}
        data-primary-action={shift.isOpen ? undefined : true}
        className={`${selectClass} mt-2`}
        value={choice}
        disabled={pending}
        onChange={(event) => choose(event.target.value)}
      >
        {shift.isOpen && <option value="">{t('editPersonPlaceholder')}</option>}
        {options.map((o) => <option key={o.id} value={o.id} disabled={o.disabled}>{label(o)}</option>)}
        {ineligible.length > 0 && (
          <optgroup label={t('ineligibleGroup')}>
            {ineligible.map((p) => <option key={p.id} value={p.id}>{t(`ineligible_${p.why}`, { name: p.name })}</option>)}
          </optgroup>
        )}
      </select>
      {warning && (
        <p id={`${id}-breaks`} role="status" className="mt-2 w-fit rounded-full bg-red-100 px-3 py-1 text-sm font-medium text-red-800 dark:bg-red-950 dark:text-red-200">
          {warning}
        </p>
      )}
      {asking?.length ? (
        // The second, explicit step confirms the rules named immediately above.
        <div role="group" aria-labelledby={`${id}-breaks`} className="mt-3">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              autoFocus
              data-assignment-action
              disabled={pending}
              onClick={() => { setConfirm(asking); onAssign(choice, asking); }}
              aria-busy={pending}
              aria-describedby={`${id}-breaks`}
              className={buttonClass}
            >
              {t(pendingFeedback ? 'editSaving' : 'assignAnywayShort')}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => { setConfirm(null); onCancel?.(); select.current?.focus(); }}
              className={secondaryButtonClass}
            >
              {t('confirmCancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-3">
          {(shift.isOpen || canReassign) && <button
            type="button"
            data-assignment-action
            data-primary-action={shift.isOpen && choice ? true : undefined}
            disabled={pending || choice === '' || choice === shift.employeeId || Boolean(chosen?.disabled)}
            onClick={() => assign(choice)}
            // A tap leaves hover behind on a phone, so the disabled button drops the hover ring.
            aria-busy={pending}
            className={`${buttonClass} inline-flex items-center justify-center gap-2 disabled:hover:outline-none`}
          >
            <UserSwitch size={18} {...icon} />
            {t(pendingFeedback ? 'editSaving' : shift.isOpen ? 'editAssign' : 'editReassign')}
          </button>}
          {children}
        </div>
      )}
    </>
  );
}
