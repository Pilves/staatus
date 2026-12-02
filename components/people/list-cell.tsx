'use client';

import { useId, useLayoutEffect, useRef, useState, type ClipboardEventHandler, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

/**
 * A grid cell holding a comma-separated list of names (roles, locations) with
 * suggestions for the name being typed. A name no option matches is not
 * refused: `newHint` says it will be added on save. Fixed-positioned so the
 * table's own horizontal scroll box does not clip the list.
 */
export function ListCell({ value, options, listLabel, newHint, onChange, onPaste, onKeyDown, ...input }: {
  value: string;
  options: string[];
  listLabel: string;
  newHint: (name: string) => string;
  onChange: (value: string) => void;
  onPaste: ClipboardEventHandler<HTMLInputElement>;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  className: string;
  'aria-label': string;
  'data-cell': string;
  size: number;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [portal, setPortal] = useState<HTMLElement | null>(null);

  const comma = value.lastIndexOf(',');
  const prefix = comma === -1 ? '' : `${value.slice(0, comma)}, `;
  const typed = value.slice(comma + 1).trim();
  const chosen = new Set(value.slice(0, Math.max(comma, 0)).split(',').map((name) => name.trim().toLowerCase()));
  const matches = options.filter((name) => !chosen.has(name.toLowerCase()) && name.toLowerCase().includes(typed.toLowerCase())).slice(0, 8);
  // Only once nothing matches: while a suggestion still fits, the name is more likely half-typed than new.
  const isNew = matches.length === 0 && typed !== '' && !chosen.has(typed.toLowerCase()) && !options.some((name) => name.toLowerCase() === typed.toLowerCase());
  const shown = open && (matches.length > 0 || isNew);

  // Scroll and viewport changes can move the cell, as can a page-scale spring
  // without a scroll event. Measure only while suggestions are visible.
  const field = useRef<HTMLInputElement>(null);
  const listElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    let frame = 0;
    let previous = '';
    const follow = () => {
      if (!field.current || !listElement.current) return;
      const next = placed(field.current);
      const geometry = `${next.left},${next.top},${next.bottom},${next.minWidth},${next.maxWidth}`;
      if (geometry === previous) return;
      previous = geometry;
      const px = (value: string | number | undefined) => value === undefined ? '' : typeof value === 'number' ? `${value}px` : value;
      const style = listElement.current.style;
      style.left = px(next.left);
      style.top = px(next.top);
      style.bottom = px(next.bottom);
      style.minWidth = px(next.minWidth);
      style.maxWidth = px(next.maxWidth);
    };
    const tick = () => { follow(); frame = requestAnimationFrame(tick); };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    follow();
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [shown, portal]);

  function show(element: HTMLInputElement, start: number) {
    setPortal(element.closest<HTMLElement>('[data-shell]') ?? document.body);
    setActive(start);
    setOpen(true);
  }

  function pick(name: string) {
    onChange(prefix + name);
    setOpen(false);
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (matches.length === 0) return;
      event.preventDefault();
      if (!shown) return show(event.currentTarget, 0);
      setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
    } else if (event.key === 'Escape' && shown) {
      event.preventDefault();
      setOpen(false);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && shown && matches[active]) {
      event.preventDefault();
      pick(matches[active]);
    } else onKeyDown(event);
  }

  const list = <div
        ref={listElement}
        id={listId}
        hidden={!shown}
        className="fixed z-20 rounded-md border border-zinc-300 bg-white text-sm shadow-md dark:border-zinc-700 dark:bg-zinc-900"
      >
        <ul role="listbox" aria-label={listLabel}>
          {matches.map((name, index) => (
            <li
              key={name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => { event.preventDefault(); pick(name); }}
              className={`min-h-11 cursor-pointer px-3 py-2.5 ${index === active ? 'bg-zinc-200 dark:bg-zinc-700' : ''}`}
            >
              {name}
            </li>
          ))}
        </ul>
        {isNew && <p className="px-3 py-2.5 text-zinc-700 dark:text-zinc-300">{newHint(typed)}</p>}
      </div>;

  return (
    <>
      <input
        {...input}
        ref={field}
        value={value}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && matches[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.target.value);
          show(event.target, event.target.value.slice(event.target.value.lastIndexOf(',') + 1).trim() ? 0 : -1);
        }}
        onPaste={onPaste}
        onKeyDown={keys}
        onFocus={(event) => show(event.currentTarget, -1)}
        onBlur={() => setOpen(false)}
      />
      {portal ? createPortal(list, portal) : list}
    </>
  );
}

/** Under the cell, or above it when the screen has too little room below, and never past the right edge. */
function placed(element: HTMLInputElement): CSSProperties {
  const box = element.getBoundingClientRect();
  const below = window.innerHeight - box.bottom >= 240 || box.top < 240;
  const width = Math.min(Math.max(box.width, 200), window.innerWidth - 16);
  const left = Math.max(8, Math.min(box.left, window.innerWidth - 8 - width));
  return {
    position: 'fixed', left, minWidth: width, maxWidth: Math.min(320, window.innerWidth - 8 - left),
    top: below ? box.bottom : undefined,
    bottom: below ? undefined : window.innerHeight - box.top,
  };
}
