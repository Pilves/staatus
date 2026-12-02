'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { checkboxClass, helpClass, buttonClass, useFormSubmit } from '@/components/kit/form-kit';
import { ColleagueCombobox } from './colleague-combobox';

export function EmployeePairing({ employeeId, colleagues, initial }: {
  employeeId: string;
  colleagues: { id: string; name: string; erased?: boolean }[];
  initial: { avoid: string[]; mentors: string[]; prefersSupport: boolean };
}) {
  const t = useTranslations('EmployeePairing');
  const { pending, error, saved, feedback, send, clear } = useFormSubmit();
  const [avoid, setAvoid] = useState(initial.avoid.filter((id) => colleagues.some((p) => p.id === id && !p.erased)));
  const [mentors, setMentors] = useState(initial.mentors);
  const [prefersSupport, setNeedsSupport] = useState(initial.prefersSupport);
  const toggle = (id: string, list: string[], set: (next: string[]) => void) => { clear(); set(list.includes(id) ? list.filter((v) => v !== id) : [...list, id]); };
  const pickerLabels = { placeholder: t('pickerPlaceholder'), noMatch: (query: string) => t('pickerNoMatch', { query }), remove: (name: string) => t('pickerRemove', { name }) };
  return <form onSubmit={(event) => {
    event.preventDefault();
    void send(`/api/owner/employees/${employeeId}/pairing`, { avoid, mentors: prefersSupport ? mentors : [], prefersSupport }, null);
  }} className="space-y-6">
    <p className={helpClass}>{t('help')}</p>
    <fieldset disabled={pending}>
      <legend className="text-base font-medium">{t('avoid')}</legend>
      <p className={`${helpClass} mt-1`}>{t('avoidHelp')}</p>
      {colleagues.some((p) => !p.erased)
        ? <ColleagueCombobox disabled={pending}
            options={colleagues.filter((p) => !p.erased && !avoid.includes(p.id))}
            chosen={colleagues.filter((p) => avoid.includes(p.id))}
            onToggle={(id) => toggle(id, avoid, setAvoid)}
            labels={{ ...pickerLabels, field: t('avoid') }} />
        : <p className={helpClass}>{t('noColleagues')}</p>}
    </fieldset>
    <fieldset disabled={pending}>
      <legend className="text-base font-medium">{t('training')}</legend>
      <label className="flex min-h-11 items-center gap-3 py-2">
        <input type="checkbox" className={checkboxClass} checked={prefersSupport} onChange={(event) => { clear(); setNeedsSupport(event.target.checked); }} />
        <span>{t('prefersSupport')}</span>
      </label>
      <p className={helpClass}>{t('trainingHelp')}</p>
      {prefersSupport && <fieldset className="mt-3">
        <legend className="text-sm font-medium">{t('mentors')}</legend>
        <ColleagueCombobox disabled={pending}
          options={colleagues.filter((p) => !p.erased && !mentors.includes(p.id))}
          chosen={colleagues.filter((p) => mentors.includes(p.id)).map((p) => (p.erased ? { id: p.id, name: t('unavailableColleague') } : p))}
          onToggle={(id) => toggle(id, mentors, setMentors)}
          labels={{ ...pickerLabels, field: t('mentors') }} />
        {mentors.length === 0 && <p className={`${helpClass} mt-2`}>{t('chooseMentor')}</p>}
      </fieldset>}
    </fieldset>
    <button type="submit" className={buttonClass} disabled={pending || (prefersSupport && mentors.length === 0)} aria-busy={pending}>{t(pending ? 'saving' : 'save')}</button>
    {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm text-red-700 dark:text-red-300">{t(error === 'invalidRequest' ? 'conflict' : 'saveError')}</p>}
    {saved && <p ref={feedback} tabIndex={-1} role="status" className={helpClass}>{t('saved')}</p>}
  </form>;
}
