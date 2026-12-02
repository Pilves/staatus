'use client';

import { useEffect, useRef, useState } from 'react';
import { useDelayedFeedback } from './use-delayed-feedback';
import { useTranslations } from 'next-intl';
import { FloppyDisk } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, fieldClass, helpClass, labelClass } from '@/components/kit/form-kit';

const NOTE_MAX = 500;

/**
 * The shift's note in the shift panel: plain text for whoever works
 * it, which colleagues never see. `onSave` is the panel's own write, so a
 * published shift is copied into a draft first, never changed in place; the
 * holder sees the note once that draft is published. Without `onSave` the
 * note is only shown.
 */
export function ShiftNote({ note, pending, onSave }: {
  note: string | null;
  pending: boolean;
  /** Resolves true once saved; a refusal is the panel's error line. */
  onSave?: (note: string) => Promise<boolean>;
}) {
  const t = useTranslations('ScheduleGrid');
  const [text, setText] = useState(note ?? '');
  // A newer note from the server replaces the text only while nobody has edited it.
  const [noteFrom, setNoteFrom] = useState(note);
  if (note !== noteFrom) {
    setNoteFrom(note);
    if (text === (noteFrom ?? '')) setText(note ?? '');
  }
  const [saved, setSaved] = useState(false);
  const pendingFeedback = useDelayedFeedback(pending);
  // Focus moves to the confirmation after a successful save.
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (saved) status.current?.focus(); }, [saved]);

  if (!onSave) {
    return note ? (
      <section aria-labelledby="shift-panel-note-title" className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
        <h3 id="shift-panel-note-title" className={labelClass}>{t('noteTitle')}</h3>
        <p className="mt-2 text-sm leading-6 whitespace-pre-line [overflow-wrap:anywhere]">{note}</p>
      </section>
    ) : null;
  }

  return (
    <div className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
      <label htmlFor="shift-panel-note" className={labelClass}>{t('noteTitle')}</label>
      <textarea
        id="shift-panel-note" rows={3} maxLength={NOTE_MAX} value={text} disabled={pending}
        placeholder={t('noteVisibility')}
        aria-describedby={NOTE_MAX - text.length < 50 ? 'shift-panel-note-visibility shift-panel-note-count' : 'shift-panel-note-visibility'}
        onChange={(event) => { setText(event.target.value); setSaved(false); }}
        className={`${fieldClass} mt-2`}
      />
      <span id="shift-panel-note-visibility" className="sr-only">{t('noteVisibility')}</span>
      {NOTE_MAX - text.length < 50 && <p id="shift-panel-note-count" className={`${helpClass} mt-1`} role="status">{t('noteRemaining', { left: NOTE_MAX - text.length })}</p>}
      {text.trim() !== (note ?? '') && <button
        type="button"
        disabled={pending}
        aria-busy={pending}
        onClick={async () => setSaved(await onSave(text))}
        className={`${buttonClass} mt-3 inline-flex items-center justify-center gap-2`}
      >
        <FloppyDisk size={18} {...icon} />{t(pendingFeedback ? 'editSaving' : 'noteSave')}
      </button>}
      {/* Present before the save, so the confirmation is announced when it fills. */}
      <p ref={status} tabIndex={-1} role="status" className="mt-2 text-sm leading-6 focus:outline-none empty:hidden">{saved ? t('noteSaved') : ''}</p>
    </div>
  );
}
