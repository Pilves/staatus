'use client';

import { useId, useRef, useState } from 'react';
import { X } from '@phosphor-icons/react';
import { fieldClass } from '@/components/kit/form-kit';
import { icon } from '@/components/icon';

type Colleague = { id: string; name: string };

/**
 * Pick several colleagues from a long list: the chosen ones as removable chips,
 * the rest in a menu that filters as you type (owner, 2026-10-27: a checkbox per
 * colleague does not scale to bigger teams). WAI-ARIA combobox with a listbox.
 */
export function ColleagueCombobox({ options, chosen, onToggle, disabled, labels }: {
  /** Colleagues that can still be chosen. */
  options: Colleague[];
  /** Already chosen, in display order; a name may be a placeholder for an erased person. */
  chosen: Colleague[];
  onToggle: (id: string) => void;
  disabled?: boolean;
  labels: { field: string; placeholder: string; noMatch: (query: string) => string; remove: (name: string) => string };
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const needle = query.trim().toLocaleLowerCase();
  const matches = options.filter((o) => !needle || o.name.toLocaleLowerCase().includes(needle));
  const current = matches[Math.min(active, matches.length - 1)];
  const choose = (person: Colleague) => {
    onToggle(person.id);
    setQuery('');
    setActive(0);
    input.current?.focus();
  };
  return <div className="mt-3">
    {chosen.length > 0 && <ul className="mb-3 flex flex-wrap gap-2">
      {chosen.map((person) => <li key={person.id}>
        <button type="button" disabled={disabled} onClick={() => onToggle(person.id)} aria-label={labels.remove(person.name)}
          className="inline-flex min-h-9 touch-manipulation items-center gap-1.5 rounded-full border border-zinc-400 bg-zinc-100 py-1 pl-3 pr-2 text-sm hover:border-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-900 dark:hover:border-zinc-400">
          {person.name}<X size={14} {...icon} />
        </button>
      </li>)}
    </ul>}
    <div className="relative">
      <input ref={input} type="text" role="combobox" aria-label={labels.field} aria-expanded={open} aria-controls={`${id}-list`}
        aria-autocomplete="list" aria-activedescendant={open && current ? `${id}-${current.id}` : undefined}
        placeholder={labels.placeholder} autoComplete="off" disabled={disabled || options.length === 0} value={query} className={fieldClass}
        onChange={(event) => { setQuery(event.target.value); setActive(0); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
            if (matches.length) setActive((i) => (Math.min(i, matches.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          } else if (event.key === 'Enter' && open && current) {
            event.preventDefault();
            choose(current);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            setOpen(false);
          } else if (event.key === 'Backspace' && !query && chosen.length) {
            onToggle(chosen[chosen.length - 1].id);
          }
        }} />
      {open && <ul id={`${id}-list`} role="listbox" aria-label={labels.field}
        className="absolute inset-x-0 z-20 mt-2 max-h-72 overflow-auto overscroll-contain rounded-md border border-zinc-300 bg-zinc-50 p-1 shadow-[0_8px_24px_rgb(0_0_0/0.14)] dark:border-zinc-700 dark:bg-zinc-900">
        {matches.length ? matches.map((person) => <li key={person.id} id={`${id}-${person.id}`} role="option" aria-selected={person === current}
          // Keep focus in the field, so several names go in without reopening the menu.
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(person)} onMouseMove={() => setActive(matches.indexOf(person))}
          className="flex min-h-11 cursor-pointer items-center rounded px-3 aria-selected:bg-zinc-200 dark:aria-selected:bg-zinc-800">
          {person.name}
        </li>) : <li role="presentation" className="flex min-h-11 items-center px-3 text-sm text-zinc-600 dark:text-zinc-400">{labels.noMatch(query.trim())}</li>}
      </ul>}
    </div>
  </div>;
}
