'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import styles from './calendar-person-filter.module.css';

/**
 * Find a person and Only me narrow the grid's person rows. The URL
 * holds the choice (`?q=`, `?me=1`) as it holds `?role=`, replaced rather than
 * stacked per keystroke. The box keeps what is typed and follows the URL only
 * on Back/Forward, so a URL update still in flight never rewrites the text.
 * The two are exclusive: typing ends Only me, and Only me clears the search.
 */
export function CalendarPersonFilter({ query, onlyMe, matches }: {
  query: string;
  /** Absent when the viewer has no person record on this roster. */
  onlyMe?: boolean;
  matches: number;
}) {
  const t = useTranslations('CalendarPersonFilter');
  const [text, setText] = useState(onlyMe ? '' : query);
  useEffect(() => {
    const follow = () => setText(new URLSearchParams(window.location.search).get('q') ?? '');
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);
  function write(q: string, me: boolean) {
    const params = new URLSearchParams(window.location.search);
    if (q.trim()) params.set('q', q); else params.delete('q');
    if (me) params.set('me', '1'); else params.delete('me');
    window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
  }
  const searching = text.trim() !== '' && !onlyMe;
  return (
    <div className={styles.find}>
      <label className={styles.field}>
        <MagnifyingGlass className={styles.glass} size={14} {...icon} />
        <input
          type="search"
          value={text}
          aria-label={t('find')}
          placeholder={t('find')}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(event) => { setText(event.target.value); write(event.target.value, false); }}
        />
        {searching && <span className={styles.count} aria-hidden>{matches}</span>}
      </label>
      {onlyMe !== undefined && (
        <button
          type="button"
          className={styles.me}
          aria-pressed={onlyMe}
          aria-label={t('onlyMe')}
          title={t('onlyMe')}
          onClick={() => { if (!onlyMe) setText(''); write('', !onlyMe); }}
        >
          {t('me')}
        </button>
      )}
      <span role="status" className="sr-only">{searching ? t('matches', { count: matches }) : ''}</span>
    </div>
  );
}
