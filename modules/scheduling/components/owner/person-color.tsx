'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { buttonClass, helpClass, useFormSubmit } from '@/components/kit/form-kit';
import { PERSON_COLORS, personColors, type PersonColor } from '@/lib/people/person-color';

const swatch = 'flex size-11 cursor-pointer touch-manipulation items-center justify-center rounded-full border-2 border-transparent peer-checked:border-zinc-950 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent dark:peer-checked:border-zinc-50';

/** The owner's pick of a person's colour on their page: a fixed palette, never free hex. */
export function PersonColorForm({ employeeId, initial }: { employeeId: string; initial: PersonColor | null }) {
  const t = useTranslations('PersonColor');
  const { pending, error, saved, feedback, send, clear } = useFormSubmit();
  const [color, setColor] = useState<PersonColor | null>(initial);
  const choose = (next: PersonColor | null) => { clear(); setColor(next); };
  return <form onSubmit={(event) => {
    event.preventDefault();
    void send(`/api/owner/employees/${employeeId}/color`, { color }, null);
  }} className="space-y-4">
    <p className={helpClass}>{t('help')}</p>
    <fieldset disabled={pending}>
      <legend className="sr-only">{t('title')}</legend>
      <div className="flex flex-wrap gap-1">
        <label className="relative" title={t('none')}>
          <input type="radio" name="color" className="peer sr-only" checked={color === null} onChange={() => choose(null)} />
          <span aria-hidden className={swatch}>
            <span className="size-7 rounded-full border border-dashed border-zinc-500" />
          </span>
          <span className="sr-only">{t('none')}</span>
        </label>
        {personColors.map((name) => <label key={name} className="relative" title={t(name)}>
          <input type="radio" name="color" value={name} className="peer sr-only" checked={color === name} onChange={() => choose(name)} />
          <span aria-hidden className={swatch}>
            <span className="size-7 rounded-full" style={{ backgroundColor: PERSON_COLORS[name].hex }} />
          </span>
          <span className="sr-only">{t(name)}</span>
        </label>)}
      </div>
    </fieldset>
    <button type="submit" className={buttonClass} disabled={pending || color === initial} aria-busy={pending}>{t(pending ? 'saving' : 'save')}</button>
    {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm text-red-700 dark:text-red-300">{t('saveError')}</p>}
    {saved && <p ref={feedback} tabIndex={-1} role="status" className={helpClass}>{t('saved')}</p>}
  </form>;
}
