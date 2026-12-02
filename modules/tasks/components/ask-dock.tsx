'use client';

import {
  useId, useLayoutEffect, useRef, useState,
  type ClipboardEvent, type KeyboardEvent, type ReactNode,
} from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CalendarBlank, Hash, Plus, Sparkle, User, WarningCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { exitShell } from './motion';
import { DelayedLabel } from './delayed-label';
import { MotionFeedback } from './motion-feedback';
import styles from './motion.module.css';
import { dayFormat } from '@/lib/i18n/dates';
import type { QuickAddPerson, QuickAddResult } from '../quick-add';
import type { DraftLine } from './ask-draft';
import type { Section } from './board-state';
import {
  acceptMention, blocker, chipsOf, mentionAt, parseLine, pastedLines, shiftSpans, suggest, tokenFor, type Chip, type Span,
} from './dock-line';

// The Ask dock (§3d.7): the door to the board. One line becomes a
// task through the quick-add parser (`quick-add.ts`), its tokens shown as
// chips before Enter; several pasted lines become a Draft card written by one `createTasks`.
// Ctrl/⌘+Enter and the Ask button are the assistant's seam, absent
// unless `assistantEnabled`.

export type NewTask = { title: string; assigneeEmployeeId: string | null; dueOn: string | null; dueTime: string | null };

type Clock = { today: string; now: string };

/** Today and the wall-clock time in the business's zone, read when the person types. */
function tenantClock(timeZone: string): Clock {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return { today: `${parts.year}-${parts.month}-${parts.day}`, now: `${parts.hour}:${parts.minute}` };
}

type Context = { clock: Clock; locale: 'en' | 'et'; people: QuickAddPerson[]; sections: Section[] };

const parse = (text: string, dismissed: Span[], context: Context) => parseLine({
  text, today: context.clock.today, now: context.clock.now, people: context.people, sections: context.sections, locale: context.locale,
}, dismissed);

/** "Today 07:30", "Tomorrow", "Fri 30 Oct": the same words on chips and on cards. */
export function useWhenText() {
  const t = useTranslations('OwnerTasks');
  const locale = useLocale();
  const day = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (today: string, dueOn: string, dueTime: string | null) => {
    const offset = Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const date = offset === 0 ? t('today') : offset === 1 ? t('tomorrow') : offset === -1 ? t('yesterday')
      : day.format(new Date(`${dueOn}T00:00:00Z`));
    return dueTime ? `${date} ${dueTime}` : date;
  };
}

const chipClass = 'inline-flex h-7 max-w-full items-center gap-1 rounded-md border bg-zinc-50 pl-2 text-xs font-medium dark:bg-zinc-950';

function ChipView({ chip, names, when, onDismiss, onCreateSection }: {
  chip: Chip;
  names: Map<string, string>;
  when: (dueOn: string, dueTime: string | null) => string;
  onDismiss: () => void;
  onCreateSection?: (name: string) => void;
}) {
  const t = useTranslations('OwnerTasks');
  const problem = chip.kind === 'unknownPerson' || chip.kind === 'ambiguousPerson' || chip.kind === 'ambiguousSection';
  const label = chip.kind === 'person' ? names.get(chip.personId) ?? ''
    : chip.kind === 'section' ? chip.name
    : chip.kind === 'newSection' ? t('newSectionChip', { name: chip.name })
    : chip.kind === 'when' ? when(chip.dueOn, chip.dueTime)
    : chip.kind === 'unknownPerson' ? t('unknownPersonChip', { name: chip.text })
    : chip.kind === 'ambiguousPerson' ? t('ambiguousPersonChip', { name: chip.text, count: chip.count })
    : t('ambiguousSectionChip', { name: chip.text, count: chip.count });
  const Glyph = problem ? WarningCircle : chip.kind === 'person' ? User : chip.kind === 'when' ? CalendarBlank : Hash;
  return (
    <span className={`${chipClass} ${problem ? 'border-red-700/50 text-red-700 dark:border-red-300/50 dark:text-red-300' : 'border-zinc-300 dark:border-zinc-700'} ${chip.kind === 'when' ? 'tabular-nums' : ''}`}>
      <Glyph size={14} {...icon} className="flex-none" />
      <span className="truncate">{label}</span>
      {chip.kind === 'newSection' && onCreateSection && (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onCreateSection(chip.name)}
          className="ml-1 rounded-sm font-sans underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
        >
          {t('createSection')}
        </button>
      )}
      <button
        type="button"
        aria-label={t('dismissChip', { chip: label })}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onDismiss}
        className="grid size-6 flex-none place-items-center rounded-sm text-zinc-600 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-accent dark:text-zinc-400 dark:hover:text-zinc-50"
      >
        <X size={12} {...icon} />
      </button>
    </span>
  );
}

/** The typed line under the input, transparent, so only the accent underline of each token shows. */
function Mirror({ text, result, scroll }: { text: string; result: QuickAddResult; scroll: number }) {
  const marks = [
    ...result.tokens.map((token) => ({ start: token.start, end: token.end, problem: false })),
    ...result.problems.map((problem) => ({ start: problem.start, end: problem.end, problem: true })),
  ].sort((a, b) => a.start - b.start);
  const parts: ReactNode[] = [];
  let from = 0;
  for (const mark of marks) {
    if (mark.start < from) continue;
    parts.push(text.slice(from, mark.start));
    parts.push(
      <span key={mark.start} className={`underline underline-offset-[5px] ${mark.problem ? 'decoration-red-700 decoration-wavy dark:decoration-red-300' : 'decoration-accent decoration-2'}`}>
        {text.slice(mark.start, mark.end)}
      </span>,
    );
    from = mark.end;
  }
  parts.push(text.slice(from));
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center overflow-hidden text-base whitespace-pre text-transparent">
      <span style={{ transform: `translateX(${-scroll}px)` }}>{parts}</span>
    </div>
  );
}

type EditorProps = {
  value: string;
  dismissed: Span[];
  result: QuickAddResult;
  context: Context;
  names: Map<string, string>;
  when: (dueOn: string, dueTime: string | null) => string;
  onChange: (value: string, dismissed: Span[]) => void;
  /** Overlay: the chip row rises over the view while the dock has focus (no reflow). Inline: under a Draft row. */
  chips: 'overlay' | 'inline';
  label: string;
  placeholder?: string;
  inputRef?: (el: HTMLInputElement | null) => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Shown beside the chips, e.g. why Enter did nothing. */
  note?: ReactNode;
  /** Overlay only: a line above the chip row, e.g. the status line on narrow screens. */
  above?: ReactNode;
  frameClassName: string;
  disabled?: boolean;
  onKey?: (event: KeyboardEvent<HTMLInputElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
  onCreateSection?: (name: string) => void;
};

/**
 * The chip editor shared by the dock and the Draft rows: the input, its
 * underline mirror, its chips, and the `@`/`#` suggestions (a combobox whose
 * list sits in the top layer, so no scroll container clips it).
 */
function ChipEditor(props: EditorProps) {
  const { value, dismissed, result, context, names, when, onChange, chips: placement } = props;
  const t = useTranslations('OwnerTasks');
  const listId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [scroll, setScroll] = useState(0);
  const [active, setActive] = useState(0);
  const [quiet, setQuiet] = useState<number | null>(null);

  const mention = caret === null ? null : mentionAt(value, caret);
  const options = mention ? suggest(mention.trigger, mention.query, context.people, context.sections) : [];
  const open = mention !== null && options.length > 0 && quiet !== mention.start;
  const chipList = chipsOf(result);
  const pick = Math.min(active, Math.max(options.length - 1, 0));

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (!open) { if (el.matches(':popover-open')) el.hidePopover(); return; }
    const rect = frame.current!.getBoundingClientRect();
    const above = placement === 'overlay' || rect.bottom + 260 > window.innerHeight;
    el.style.left = `${rect.left}px`;
    el.style.top = above ? 'auto' : `${rect.bottom + 4}px`;
    el.style.bottom = above ? `${window.innerHeight - rect.top + (placement === 'overlay' && chipList.length > 0 ? 44 : 4)}px` : 'auto';
    if (!el.matches(':popover-open')) el.showPopover();
  });

  // The caret an accepted suggestion leaves, placed as soon as its line commits,
  // before the next keystroke. A frame later would move it back in front of
  // whatever was typed meanwhile.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = input.current;
    const at = pendingCaret.current;
    if (!el || at === null) return;
    pendingCaret.current = null;
    el.setSelectionRange(at, at);
    setScroll(el.scrollLeft);
  });

  function sync(el: HTMLInputElement) {
    setCaret(el.selectionStart);
    setScroll(el.scrollLeft);
  }

  function accept(index: number) {
    if (!mention) return;
    const option = options[index];
    const name = 'firstName' in option ? `${option.firstName} ${option.lastName}` : option.name;
    const next = acceptMention(value, mention, tokenFor(mention.trigger, name));
    onChange(next.text, shiftSpans(dismissed, value, next.text));
    setCaret(next.caret);
    setActive(0);
    pendingCaret.current = next.caret;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (open && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((pick + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        accept(pick);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setQuiet(mention!.start);
        return;
      }
    }
    props.onKey?.(event);
  }

  const setRef = (el: HTMLInputElement | null) => {
    input.current = el;
    props.inputRef?.(el);
  };

  const chipRow = chipList.length > 0 || props.note ? (
    <div className={placement === 'overlay'
      ? 'pointer-events-none hidden flex-wrap items-center gap-1.5 group-focus-within/dock:flex [&>*]:pointer-events-auto'
      : 'mt-1.5 flex flex-wrap items-center gap-1.5'}>
      {chipList.map((chip) => (
        <ChipView
          key={`${chip.kind}-${chip.spans[0].start}`}
          chip={chip}
          names={names}
          when={when}
          onCreateSection={props.onCreateSection}
          onDismiss={() => {
            onChange(value, [...dismissed, ...chip.spans]);
            input.current?.focus();
          }}
        />
      ))}
      {props.note}
    </div>
  ) : null;

  return (
    <div className="relative min-w-0">
      {placement === 'overlay' && (
        // One column over the view, bottom-up: the chips (while typing), and
        // above them whatever `above` carries, so a wrapped chip row pushes it up.
        <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex flex-col gap-2">
          {props.above && <div className="pointer-events-auto self-end">{props.above}</div>}
          {chipRow}
        </div>
      )}
      <div
        ref={frame}
        className={`flex items-center has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent ${props.frameClassName}`}
      >
        {props.leading}
        <div className="relative h-full min-w-0 flex-1">
          <Mirror text={value} result={result} scroll={scroll} />
          <input
            ref={setRef}
            value={value}
            disabled={props.disabled}
            aria-label={props.label}
            placeholder={props.placeholder}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open ? `${listId}-${pick}` : undefined}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            onChange={(event) => {
              const next = event.target.value;
              onChange(next, shiftSpans(dismissed, value, next));
              setQuiet(null);
              setActive(0);
              sync(event.target);
            }}
            onSelect={(event) => sync(event.currentTarget)}
            onScroll={(event) => setScroll(event.currentTarget.scrollLeft)}
            onFocus={(event) => sync(event.currentTarget)}
            onBlur={() => setCaret(null)}
            onKeyDown={onKeyDown}
            onPaste={props.onPaste}
            className="relative h-full w-full min-w-0 bg-transparent text-base text-zinc-950 caret-zinc-950 outline-none placeholder:text-zinc-500 disabled:opacity-60 dark:placeholder:text-zinc-400 dark:text-zinc-50 dark:caret-zinc-50"
          />
        </div>
        {props.trailing}
      </div>
      {placement === 'inline' && chipRow}
      <ul
        ref={list}
        id={listId}
        popover="manual"
        role="listbox"
        aria-label={mention?.trigger === '#' ? t('sections') : t('people')}
        className={`${styles.dialog} fixed m-0 max-h-64 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border border-zinc-300 bg-zinc-50 p-1 text-sm text-zinc-950 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50`}
      >
        {open && (
          <li role="presentation" className="px-2 pt-1 pb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400">
            {mention?.trigger === '#' ? t('sections') : t('people')}
          </li>
        )}
        {open && options.map((option, index) => {
          const person = 'firstName' in option;
          const name = person ? `${option.firstName} ${option.lastName}`.trim() : option.name;
          return (
            <li
              key={option.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === pick}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => accept(index)}
              onMouseEnter={() => setActive(index)}
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded-sm px-2 aria-selected:bg-accent/10 aria-selected:text-zinc-950 dark:aria-selected:text-zinc-50"
            >
              {person ? <User size={16} {...icon} /> : <Hash size={16} {...icon} />}
              <span className="truncate">{name}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** "→ Opening": the section a line lands in unless it names one with `#`. */
function TargetPicker({ sections, target, effective, onTarget }: {
  sections: Section[]; target: string; effective: Section | undefined; onTarget: (id: string) => void;
}) {
  const t = useTranslations('OwnerTasks');
  return (
    <Menu
      sensitive
      label={t('targetSection', { section: effective?.name ?? '' })}
      items={sections.map((s) => ({ label: s.name, current: s.id === target, onSelect: () => onTarget(s.id) }))}
      triggerClassName="inline-flex h-11 max-w-36 flex-none items-center gap-1 rounded-md px-2 text-sm text-zinc-600 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:h-8 sm:max-w-48 dark:text-zinc-400 dark:hover:text-zinc-50"
      trigger={<span className="truncate">{t('addToSection', { section: effective?.name ?? '' })}</span>}
    />
  );
}

type Row = { key: number; text: string; dismissed: Span[]; include: boolean };

export type DockProps = {
  sections: Section[];
  people: QuickAddPerson[];
  names: Map<string, string>;
  today: string;
  timeZone: string;
  target: string;
  onTarget: (sectionId: string) => void;
  /** Resolves to a sentence when the write was refused. */
  onCreate: (sectionId: string, task: NewTask, from: DOMRect) => Promise<string | null>;
  onCreateMany: (sectionId: string, tasks: NewTask[], from: DOMRect[]) => Promise<string | null>;
  onCreateSection: (name: string) => Promise<string | null>;
  /** ⌘Z/Ctrl+Z in an empty dock: true when it undid the last action. */
  onUndoKey: () => boolean;
  /** Esc hands focus back to the board. */
  onLeave: () => void;
  status: ReactNode;
  inputRef: (el: HTMLInputElement | null) => void;
  /** Shows Ask and enables Ctrl/⌘+Enter. Absent, never greyed, without an assistant (E1). */
  assistantEnabled?: boolean;
  /** The assistant's draft for the line as Draft rows, or the sentence to show when it drafted none; nothing is written. */
  onAsk?: (line: string) => Promise<{ rows: DraftLine[]; note: string | null } | { note: string }>;
};

export function AskDock(props: DockProps) {
  const { sections, people, names, timeZone } = props;
  const t = useTranslations('OwnerTasks');
  const locale = useLocale() === 'et' ? 'et' : 'en';
  const whenText = useWhenText();
  const [clock, setClock] = useState<Clock>({ today: props.today, now: '00:00' });
  const [text, setText] = useState('');
  const [dismissed, setDismissed] = useState<Span[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);
  const draftSaving = useRef(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const nextKey = useRef(0);
  const frame = useRef<HTMLDivElement>(null);
  const draftRoot = useRef<HTMLDivElement>(null);
  const rowsNow = useRef(rows);
  useLayoutEffect(() => { rowsNow.current = rows; });
  const input = useRef<HTMLInputElement | null>(null);
  const inputRevision = useRef(0);
  // The dock as last rendered, for a write that answers after the person typed on.
  const latest = useRef({ text, open: false });

  useLayoutEffect(() => { latest.current = { text, open: rows !== null }; });

  const context: Context = { clock, locale, people, sections };
  const result = parse(text, dismissed, context);
  const when = (dueOn: string, dueTime: string | null) => whenText(clock.today, dueOn, dueTime);
  const effective = sections.find((s) => s.id === (result.sectionId ?? props.target)) ?? sections[0];

  function change(value: string, spans: Span[]) {
    inputRevision.current += 1;
    setClock(tenantClock(timeZone));
    setText(value);
    setDismissed(spans);
    setNote(null);
  }

  async function createSection(name: string) {
    const failed = await props.onCreateSection(name);
    setNote(failed);
  }

  async function submit() {
    if (busy) return;
    if (text.trim() === '') return;
    const now = parse(text, dismissed, { ...context, clock: tenantClock(timeZone) });
    const blocked = blocker(now, t, names);
    if (blocked) { setNote(blocked); return; }
    // Its card is on the board in the same render, so the dock is free for the next line at once.
    const line = { text, dismissed };
    setText('');
    setDismissed([]);
    setNote(null);
    const failed = await props.onCreate(now.sectionId ?? effective.id, {
      title: now.title, assigneeEmployeeId: now.assigneeId, dueOn: now.dueOn, dueTime: now.dueTime,
    }, frame.current!.getBoundingClientRect());
    if (failed) giveBack(line, failed);
  }

  /**
   * A line the server refused comes back with the reason: into the dock when
   * it is still empty, otherwise as a Draft row, so neither it nor what was
   * typed since is lost.
   */
  function giveBack(line: DraftLine, reason: string) {
    const now = latest.current;
    // Written at once, so a second refusal before the next render finds the dock taken.
    if (!now.open && now.text.trim() === '') {
      inputRevision.current += 1;
      latest.current = { text: line.text, open: false };
      setText(line.text);
      setDismissed(line.dismissed);
      setNote(reason);
      return;
    }
    latest.current = { ...now, open: true };
    const row = { key: nextKey.current++, text: line.text, dismissed: line.dismissed, include: true };
    setRows((all) => [...(all ?? []), row]);
    setDraftNote(reason);
  }

  /** The Draft closes into the dock, ready for the next line. */
  function closeDraft() {
    input.current?.focus();
    exitShell(draftRoot.current);
    setRows(null);
  }

  function openDraft(lines: string[]) {
    const all = [...(text.trim() ? [text.trim()] : []), ...lines];
    showDraft(all.map((line) => ({ text: line, dismissed: [] })), all.length > 20 ? t('draftLimit', { count: 20 }) : null);
  }

  function showDraft(lines: DraftLine[], cardNote: string | null, clearInput = true) {
    setDraftNote(cardNote);
    const added = lines.slice(0, 20).map((line) => ({ key: nextKey.current++, text: line.text, dismissed: line.dismissed, include: true }));
    setRows((all) => [...(all ?? []), ...added]);
    setClock(tenantClock(timeZone));
    if (clearInput) {
      inputRevision.current += 1;
      setText('');
      setDismissed([]);
      setNote(null);
    }
  }

  /** The line was a request, not a task: the assistant's rows replace it in a Draft. */
  async function ask() {
    if (busy || !props.assistantEnabled || !props.onAsk || text.trim() === '') return;
    const revision = inputRevision.current;
    setBusy(true);
    const answer = await props.onAsk(text.trim());
    setBusy(false);
    if ('rows' in answer) showDraft(answer.rows, answer.note, inputRevision.current === revision);
    else setNote(answer.note);
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      // Without an assistant the AI path is absent (E1): the key adds the line as Enter does.
      void (props.assistantEnabled ? ask() : submit());
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (rows) { if (!draftSaving.current) closeDraft(); return; }
      props.onLeave();
      return;
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'z' && text === '' && props.onUndoKey()) event.preventDefault();
  }

  const noteView = note ? (
    <MotionFeedback key={note} inline role="alert" className="inline-flex items-center gap-1 rounded-md bg-zinc-50 px-1 text-sm text-red-700 dark:bg-zinc-950 dark:text-red-300">
      <WarningCircle size={16} {...icon} className="flex-none" />{note}
    </MotionFeedback>
  ) : null;

  return (
    <div className="relative flex-none">
      <p aria-live="polite" className="sr-only">{rows ? t('draftOpened', { count: rows.length }) : ''}</p>
      {rows && (
        <DraftCard
          rootRef={draftRoot}
          rows={rows}
          setRows={setRows}
          nextKey={() => nextKey.current++}
          context={context}
          names={names}
          when={when}
          note={draftNote}
          target={effective}
          sections={sections}
          onTarget={props.onTarget}
          busy={draftBusy}
          setBusy={(value) => { draftSaving.current = value; setDraftBusy(value); }}
          onClose={closeDraft}
          onConfirm={async (tasks, from) => {
            const submittedKeys = new Set(rows.filter((row) => row.include && row.text.trim() !== '').map((row) => row.key));
            const failed = await props.onCreateMany(effective.id, tasks, from);
            if (!failed) {
              input.current?.focus();
              if (rowsNow.current?.every((row) => submittedKeys.has(row.key))) exitShell(draftRoot.current);
              setRows((all) => {
                const remaining = all?.filter((row) => !submittedKeys.has(row.key));
                return remaining?.length ? remaining : null;
              });
            }
            return failed;
          }}
          refreshClock={() => setClock(tenantClock(timeZone))}
        />
      )}
      <div className="group/dock relative grid grid-cols-[minmax(0,1fr)_minmax(0,45rem)_minmax(0,1fr)] items-center border-t border-zinc-300 py-2 sm:h-16 sm:py-0 xl:gap-x-6 dark:border-zinc-700">
        <div className="min-w-0 max-xl:hidden">{props.status}</div>
        {/* Column 2 at every width: below xl the status cell is hidden, and the line would take the first, zero-width column. */}
        <div ref={frame} className="col-start-2">
          <ChipEditor
            value={text}
            dismissed={dismissed}
            result={result}
            context={context}
            names={names}
            when={when}
            onChange={change}
            chips="overlay"
            label={t('dockLabel')}
            placeholder={t('dockPlaceholder')}
            inputRef={(el) => { input.current = el; props.inputRef(el); }}
            note={noteView}
            above={props.status ? <div className="xl:hidden">{props.status}</div> : null}
            onKey={onKey}
            onCreateSection={(name) => void createSection(name)}
            onPaste={(event) => {
              const lines = pastedLines(event.clipboardData.getData('text/plain'));
              if (lines.length < 2) return;
              event.preventDefault();
              openDraft(lines);
            }}
            frameClassName={`gap-2 rounded-lg border border-zinc-300 bg-zinc-50 pr-1 pl-3 max-sm:flex-wrap max-sm:py-1 max-sm:[&>div]:h-11 max-sm:[&>div]:basis-[calc(100%-2rem)] sm:h-12 dark:border-zinc-700 dark:bg-zinc-950 ${busy ? 'opacity-70' : ''}`}
            leading={<Plus size={18} {...icon} className="flex-none text-zinc-600 dark:text-zinc-400" />}
            trailing={<>
              {props.assistantEnabled && (
                <button
                  type="button"
                  onClick={() => void ask()}
                  disabled={busy}
                  aria-busy={busy || undefined}
                  className="inline-flex h-11 flex-none items-center gap-1 rounded-md px-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 sm:h-8"
                >
                  <Sparkle size={16} {...icon} />{busy ? <DelayedLabel normal={t('ask')} pending={t('asking')} /> : t('ask')}
                </button>
              )}
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { void submit(); input.current?.focus(); }}
                disabled={busy}
                className="inline-flex h-11 flex-none items-center gap-1 rounded-md bg-accent px-3 text-sm font-semibold text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 sm:h-8"
              ><Plus size={16} {...icon} />{t('addTask')}</button>
              <fieldset disabled={draftBusy}><TargetPicker sections={sections} target={props.target} effective={effective} onTarget={props.onTarget} /></fieldset>
            </>}
          />
        </div>
      </div>
    </div>
  );
}

function DraftCard({ rootRef, rows, setRows, nextKey, context, names, when, note, target, sections, onTarget, onClose, onConfirm, refreshClock, busy, setBusy }: {
  rootRef: React.RefObject<HTMLDivElement | null>;
  rows: Row[];
  setRows: (update: (rows: Row[] | null) => Row[] | null) => void;
  nextKey: () => number;
  context: Context;
  names: Map<string, string>;
  when: (dueOn: string, dueTime: string | null) => string;
  note: string | null;
  target: Section;
  sections: Section[];
  onTarget: (id: string) => void;
  onClose: () => void;
  onConfirm: (tasks: NewTask[], from: DOMRect[]) => Promise<string | null>;
  refreshClock: () => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const t = useTranslations('OwnerTasks');
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const rowEls = useRef(new Map<number, HTMLElement>());
  const focusKey = useRef<number | null>(null);

  const parsed = rows.map((row) => ({ row, result: parse(row.text, row.dismissed, context) }));
  const counted = parsed.filter(({ row }) => row.include && row.text.trim() !== '');
  const blocked = counted.map(({ row, result }) => ({ key: row.key, why: blocker(result, t, names, target) })).filter((b) => b.why);
  const ready = counted.length > 0 && counted.length <= 20 && blocked.length === 0;

  useLayoutEffect(() => {
    if (focusKey.current === null) return;
    rowEls.current.get(focusKey.current)?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
    focusKey.current = null;
  });

  const update = (key: number, patch: Partial<Row>) => setRows((all) => all?.map((r) => (r.key === key ? { ...r, ...patch } : r)) ?? null);

  async function confirm() {
    if (!ready || busy) return;
    setBusy(true);
    const failed = await onConfirm(
      counted.map(({ result }) => ({ title: result.title, assigneeEmployeeId: result.assigneeId, dueOn: result.dueOn, dueTime: result.dueTime })),
      counted.map(({ row }) => rowEls.current.get(row.key)?.getBoundingClientRect() ?? new DOMRect()),
    );
    setBusy(false);
    setError(failed);
  }

  return (
    <div
      ref={rootRef}
      role="group"
      aria-labelledby={titleId}
      className={`${styles.enter} absolute inset-x-0 bottom-full z-20 mx-auto mb-2 flex max-h-[60dvh] w-full max-w-[45rem] flex-col rounded-lg border border-zinc-300 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950`}
    >
      <div className="flex h-12 flex-none items-center gap-2 border-b border-zinc-300 pr-1 pl-4 dark:border-zinc-700">
        <h2 id={titleId} className="text-sm font-medium">{t('draftTitle')}</h2>
        <span className="text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{t('draftCount', { count: counted.length })}</span>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label={t('draftClose')}
          className="ml-auto grid size-10 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X size={18} {...icon} />
        </button>
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {parsed.map(({ row, result }, index) => {
          const why = blocked.find((b) => b.key === row.key)?.why;
          return (
            <li
              key={row.key}
              ref={(el) => { if (el) rowEls.current.set(row.key, el); else rowEls.current.delete(row.key); }}
              className="flex items-start gap-2 border-b border-zinc-300/70 py-2 last:border-b-0 dark:border-zinc-700/70"
            >
              <input
                type="checkbox"
                checked={row.include}
                disabled={busy}
                onChange={(event) => update(row.key, { include: event.target.checked })}
                aria-label={t('draftInclude', { row: index + 1 })}
                className="mt-3 size-4 flex-none accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
              <div className={`min-w-0 flex-1 ${row.include ? '' : 'opacity-50'}`}>
                <ChipEditor
                  value={row.text}
                  dismissed={row.dismissed}
                  disabled={busy}
                  result={result}
                  context={context}
                  names={names}
                  when={when}
                  onChange={(text, spans) => { refreshClock(); update(row.key, { text, dismissed: spans }); }}
                  chips="inline"
                  label={t('draftRow', { row: index + 1 })}
                  frameClassName="h-10 rounded-md border border-zinc-300 bg-zinc-50 px-2 dark:border-zinc-700 dark:bg-zinc-950"
                  onKey={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void confirm(); }
                  }}
                  note={why && row.include ? (
                    <span className="inline-flex items-center gap-1 text-xs text-red-700 dark:text-red-300">
                      <WarningCircle size={14} {...icon} className="flex-none" />{why}
                    </span>
                  ) : null}
                />
              </div>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-none flex-wrap items-center gap-2 border-t border-zinc-300 px-4 py-3 dark:border-zinc-700">
        <button
          type="button"
          onClick={() => {
            const key = nextKey();
            focusKey.current = key;
            setRows((all) => (all && all.length < 20 ? [...all, { key, text: '', dismissed: [], include: true }] : all));
          }}
          disabled={busy || rows.length >= 20}
          className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
        >
          <Plus size={16} {...icon} />{t('draftAddRow')}
        </button>
        <fieldset disabled={busy}><TargetPicker sections={sections} target={target.id} effective={target} onTarget={onTarget} /></fieldset>
        <div className="ml-auto flex items-center gap-3">
          {(error || note || counted.length > 20) && <p role={error ? 'alert' : undefined} className={`text-sm ${error ? 'text-red-700 dark:text-red-300' : 'text-zinc-600 dark:text-zinc-400'}`}>{error ?? (counted.length > 20 ? t('draftBatchLimit', { count: 20 }) : note)}</p>}
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={!ready || busy}
            aria-busy={busy || undefined}
            className="min-h-10 touch-manipulation rounded-md bg-accent px-4 text-sm font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60"
          >
            {t('draftAdd', { count: counted.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
