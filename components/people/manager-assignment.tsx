'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { AccessLevel, ManagerState } from '@/lib/people/managers';
import { optionClass } from '../settings/choice-form';
import { checkboxClass, helpClass, secondaryButtonClass, useFormSubmit } from '../kit/form-kit';

type Option = { id: string; name: string };

const levels: readonly AccessLevel[] = ['owner', 'location_manager', 'employee'];

/**
 * One person's access level (§3.6) in the person page's Access
 * section: the owner reads it and changes it here.
 *
 * Folded into a `<details>`: changing someone's access is rare, and the status
 * line already states the current level in words. A person with no account
 * has no level, and the line says why; the invitation control above is how
 * they get one.
 *
 * `manager` is undefined when that read failed: the section keeps its
 * invitation control and loses only this one.
 *
 * With one location there is nothing to choose (P6): no tick-list, and
 * Manager means that location.
 *
 * A save folds the disclosure back onto its summary; the status line above is
 * a live region, so the new level is read out once the refresh lands.
 */
export function ManagerAssignment({ manager, locations }: {
  manager: ManagerState | undefined;
  locations: Option[];
}) {
  const t = useTranslations('OwnerManagers');
  const { pending, error, feedback, send } = useFormSubmit();
  const [level, setLevel] = useState<AccessLevel | null>(manager?.role ?? null);
  const [selected, setSelected] = useState<string[]>(manager?.locationIds ?? []);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  if (!manager) return null;
  if (!manager.userId || !manager.role) return <p className={`${helpClass} mt-2`}>{t('noLogin')}</p>;
  const { id, role } = manager;

  const only = locations.length === 1 ? locations[0] : null;
  const named = locations.filter((item) => manager.locationIds.includes(item.id)).map((item) => item.name);
  const status = role === 'location_manager' && named.length > 0
    ? t('levelAt', { level: t(role), locations: named.join(', ') })
    : t('level', { level: t(role) });
  const locationIds = level !== 'location_manager' ? [] : only ? [only.id] : selected;
  const unchanged = level === role && (level !== 'location_manager'
    || (locationIds.length === manager.locationIds.length && locationIds.every((item) => manager.locationIds.includes(item))));

  function save() {
    return send(`/api/owner/managers/${id}`, { role: level, locationIds }, 'manager', () => {
      if (disclosure.current) disclosure.current.open = false;
      summary.current?.focus();
    }, 'PUT');
  }

  return (
    <div className="mt-2">
      <p role="status" className={helpClass}>{status}</p>
      <details ref={disclosure} className="mt-1">
        <summary ref={summary} className="inline-flex min-h-11 w-fit cursor-pointer touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
          {t('edit')}
        </summary>
        <fieldset disabled={pending} className="mt-2 max-w-xl space-y-2">
          <legend className="mb-1 text-sm font-medium">{t('levelLegend')}</legend>
          {levels.map((choice) => (
            <label key={choice} className={optionClass}>
              <input
                type="radio" name={`access-${id}`} value={choice} checked={level === choice}
                onChange={() => setLevel(choice)} className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
              />
              <span>
                <span className="block text-base font-medium">{t(choice)}</span>
                <span className="block text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(`${choice}Help`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {level === 'location_manager' && (
          locations.length === 0 ? <p className={`${helpClass} mt-2`}>{t('noLocations')}</p>
            : only ? <p className={`${helpClass} mt-2`}>{t('helpOne', { location: only.name })}</p> : (
              <>
                <fieldset disabled={pending} className="mt-3 space-y-1">
                  <legend className="mb-1 text-sm font-medium">{t('legend')}</legend>
                  {locations.map((item) => (
                    <label key={item.id} className="flex min-h-11 w-fit cursor-pointer touch-manipulation items-center gap-3 py-1 text-base">
                      <input
                        type="checkbox"
                        checked={selected.includes(item.id)}
                        onChange={(event) => setSelected((current) => (
                          event.target.checked ? [...current, item.id] : current.filter((value) => value !== item.id)
                        ))}
                        className={checkboxClass}
                      />
                      <span className="[overflow-wrap:anywhere]">{item.name}</span>
                    </label>
                  ))}
                </fieldset>
                <p className={`${helpClass} mt-1`}>{t('help')}</p>
              </>
            )
        )}
        <div className="mt-3">
          <button
            type="button" disabled={pending || unchanged || (level === 'location_manager' && locationIds.length === 0)}
            className={secondaryButtonClass} onClick={save}
          >
            {t(pending ? 'saving' : 'save')}
          </button>
        </div>
        {error && (
          <p ref={feedback} tabIndex={-1} role="alert" className="mt-2 text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
            {t(error)}
          </p>
        )}
        <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      </details>
    </div>
  );
}
