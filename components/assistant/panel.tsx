'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { CheckCircle, Sparkle, WarningCircle, XCircle } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, fieldClass, secondaryButtonClass } from '@/components/kit/form-kit';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';
import { Panel } from '@/components/kit/panel';
import type { Proposal, TurnEvent, TurnResult } from '@/lib/assistant/agent';
import { redactUuids } from '@/lib/assistant/redact';
import { dayFormat, formatDay, timeFormat } from '@/lib/i18n/dates';
import type { Executed } from '@/lib/assistant/summary';
import { answerProposal, trimTranscript, withUserText } from '@/lib/assistant/transcript';
import { reasonOf } from '@/modules/scheduling/components/schedule/assign-picker';

/**
 * Ask Staatus's side panel: the transcript, a proposal card for every
 * write the assistant asks for, a "what ran" line under every tool that
 * executed, and the input. The conversation lives here in memory and nowhere
 * else — closing the panel keeps it, reloading the page ends it, and with it
 * every proposal not yet confirmed.
 *
 * `messages` is the API-shaped transcript the server needs back on every
 * turn; `items` is what the person sees. They are appended together. What a
 * turn sends is kept before the request goes out, so a failed turn never
 * loses a tool result the transcript owes — the next message follows it.
 */
type Message = TurnResult['messages'][number];
export type ProposalState = 'pending' | 'confirmed' | 'dismissed' | 'unknown' | { failed: string };
type Item =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'ran'; ran: Executed }
  | { kind: 'proposal'; proposal: Proposal; state: ProposalState }
  | { kind: 'note'; note: 'stoppedRounds' | 'stoppedDeadline' | 'failed' | 'busy' | 'rateLimited' };

const key = (operation: string) => operation.replace('.', '_');
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A proposal value as the person reads it: an instant (`startsAt`) as day and
 * 24-hour time in the tenant zone, a calendar day (`startDate`, a date of
 * birth) as a date, anything else as written. Decided by the value's shape,
 * so a new write's fields read right without a list to keep.
 */
const readable = (value: unknown, locale: string, timeZone: string) => {
  if (typeof value === 'string' && ISO_INSTANT.test(value) && !Number.isNaN(Date.parse(value))) {
    const at = new Date(value);
    return `${dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone }).format(at)} ${timeFormat(locale, timeZone).format(at)}`;
  }
  if (typeof value === 'string' && ISO_DAY.test(value) && !Number.isNaN(Date.parse(value))) return formatDay(locale, value);
  return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value);
};
const BULLET = /^\s*[-*•]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;
const inline = (line: string, at = 0) => line.replace(/^#{1,6}\s+(.*)$/, '**$1**')
  .split(/\*\*(.+?)\*\*/g).map((part, index) => (index % 2 ? <strong key={`${at}.${index}`} className="font-semibold">{part}</strong> : part));

/**
 * The Markdown subset models answer in — `**bold**`, `-` and `1.` lists, line
 * breaks — as React elements. Every piece of model text stays a text node, so
 * nothing it writes can become markup; anything else (a heading's `#`) reads
 * as bold or as written. Redaction runs on the whole text before this.
 */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length;) {
    const marker = NUMBERED.test(lines[index]) ? NUMBERED : BULLET.test(lines[index]) ? BULLET : null;
    if (marker) {
      const List = marker === NUMBERED ? 'ol' : 'ul';
      const entries: string[] = [];
      while (index < lines.length && marker.test(lines[index])) entries.push(lines[index++].replace(marker, ''));
      blocks.push(<List key={index} className={`${List === 'ol' ? 'list-decimal' : 'list-disc'} pl-6`}>{entries.map((entry, at) => <li key={at}>{inline(entry)}</li>)}</List>);
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !NUMBERED.test(lines[index]) && !BULLET.test(lines[index])) paragraph.push(lines[index++]);
    if (paragraph.length === 0) { index++; continue; }
    blocks.push(<p key={index}>{paragraph.flatMap((line, at) => (at ? [<br key={at} />, ...inline(line, at)] : inline(line, at)))}</p>);
  }
  return blocks;
}

const triggerClass = 'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/**
 * One write the assistant proposes. A field the label resolver named reads as
 * its label; a field it could not name is redacted at the display boundary, so
 * an id the model put in the input is never printed — and the resolved branch
 * carries no `title`, so no id survives in the DOM either. A non-identifier
 * field still reads as its value, because that is what Confirm would run, not
 * an id — in words: Yes/No, `null` as "cleared" (a patch empties that field),
 * a decision or a mode through `value_<field>_<value>`. A write that cannot be
 * taken back says so before Confirm (`warn_<operation>`). Split out so a test
 * can render a card directly.
 */
export function ProposalCard({ proposal, state, busy, onConfirm, onDismiss }: {
  proposal: Proposal;
  state: ProposalState;
  busy: boolean;
  onConfirm: (proposal: Proposal) => void;
  onDismiss: (proposal: Proposal) => void;
}) {
  const t = useTranslations('Assistant');
  const grid = useTranslations('ScheduleGrid');
  const locale = useLocale();
  // The request config sets the tenant's zone on a tenant host (`i18n/request.ts`), the only place the panel renders.
  const timeZone = useTimeZone() ?? 'UTC';
  const label = `operation_${key(proposal.operation)}`;
  // The rules the write breaks, read when it was proposed; `input.acknowledge`
  // is exactly these, so confirming acknowledges what the card names.
  const breaks = proposal.breaks ?? [];
  const rules = breaks.map((rule) => grid(`reason_${reasonOf[rule as keyof typeof reasonOf]}`)).join(', ');
  const warning = `warn_${key(proposal.operation)}`;
  const status = useRef<HTMLParagraphElement>(null);
  const was = useRef(state);
  // Confirm and Cancel unmount with the choice; focus goes to what replaced them, not to the page.
  useEffect(() => {
    if (was.current === 'pending' && state !== 'pending') status.current?.focus();
    was.current = state;
  }, [state]);
  const taskNotes = Array.isArray(proposal.input.tasks) ? proposal.input.tasks.flatMap((task: unknown, index: number) => {
    if (!task || typeof task !== 'object') return [];
    const { title, notes } = task as Record<string, unknown>;
    return typeof title === 'string' && typeof notes === 'string' && notes.trim() ? [{ title, notes, index }] : [];
  }) : [];
  const shown = (field: string, value: unknown) => {
    if (typeof value === 'boolean') return t(value ? 'value_true' : 'value_false');
    if (value === null) return t('value_cleared');
    if (typeof value === 'string' && t.has(`value_${field}_${value}`)) return t(`value_${field}_${value}`);
    return redactUuids(readable(value, locale, timeZone), t('redacted'));
  };
  return (
    <section aria-label={t('proposalTitle')} className="rounded-md border border-zinc-300 p-4 dark:border-zinc-700">
      <p className="text-sm font-medium">{t('proposalTitle')} · {t.has(label) ? t(label) : proposal.operation}</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {Object.entries(proposal.input).filter(([field]) => field !== 'acknowledge' || breaks.length > 0).map(([field, value]) => (
          <div key={field} className="contents">
            <dt className="text-zinc-600 dark:text-zinc-400">{t.has(`field_${field}`) ? t(`field_${field}`) : field}</dt>
            {proposal.labels?.[field]
              ? <dd className="whitespace-pre-line">{redactUuids(proposal.labels[field], t('redacted'))}{field === 'tasks' && taskNotes.map(({ title, notes, index }) => (
                <p key={index} className="mt-2">{redactUuids(proposal.labels?.[`taskNote.${index}`] ?? title, t('redacted'))} · {t('field_notes')}: {redactUuids(notes, t('redacted'))}</p>
              ))}</dd>
              : <dd className="break-words">{field === 'acknowledge' ? rules : shown(field, value)}</dd>}
          </div>
        ))}
      </dl>
      {state === 'pending' ? (
        <>
          {t.has(warning) && <p className="mt-3 flex items-start gap-2 text-sm leading-6 font-medium"><WarningCircle size={18} className="mt-0.5 shrink-0" {...icon} />{t(warning)}</p>}
          {breaks.length > 0 && <p className="mt-3 flex items-start gap-2 text-sm leading-6 font-medium"><WarningCircle size={18} className="mt-0.5 shrink-0" {...icon} />{t('breaks', { count: breaks.length })}</p>}
          <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('proposalHelp')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => onConfirm(proposal)} disabled={busy} className={`${buttonClass} w-auto!`}>
              {breaks.length > 0 ? grid(proposal.operation === 'shifts.retime' ? 'retimeAnyway' : 'assignAnyway', { rules }) : t('confirm')}
            </button>
            <button type="button" onClick={() => onDismiss(proposal)} disabled={busy} className={secondaryButtonClass}>{t('dismiss')}</button>
          </div>
        </>
      ) : (
        <p ref={status} tabIndex={-1} className="mt-3 flex items-center gap-2 text-sm focus:outline-none">
          {state === 'confirmed' ? <CheckCircle size={18} {...icon} /> : state === 'unknown' ? <WarningCircle size={18} {...icon} /> : <XCircle size={18} {...icon} />}
          {state === 'confirmed' ? t('confirmed') : state === 'dismissed' ? t('dismissed') : state === 'unknown' ? t('confirmUnknown') : t('proposalFailed', { code: state.failed })}
        </p>
      )}
    </section>
  );
}

/**
 * Posts one turn. The transcript sent is kept before the request goes out, so
 * a turn that fails (429, 503, no network, a stream cut short) still leaves
 * the tool result it carried in place and the next message follows it
 * validly; a turn that answers replaces it with the server's longer one.
 *
 * The answer streams: `onEvent` sees progress, what ran and text
 * as they arrive, for display only. The final `done` frame is the result and
 * the only thing kept, so a proposal, a transcript and the confirm flow never
 * depend on a partial frame. An `assistant_busy` error is the model provider
 * throttling, which a second try a moment later usually gets past.
 */
export async function postTurn(
  next: Message[],
  locale: string,
  keep: (messages: Message[]) => void,
  onEvent: (event: TurnEvent) => void = () => {},
): Promise<TurnResult | { error: 'rateLimited' | 'busy' | 'failed' }> {
  keep(next);
  const response = await fetch('/api/assistant/turn', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: next, locale }),
  }).catch(() => null);
  if (!response?.ok || !response.body) return { error: response?.status === 429 ? 'rateLimited' : 'failed' };
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const chunk = await reader.read().catch(() => null);
    if (!chunk || chunk.done) return { error: 'failed' };
    buffer += chunk.value;
    for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      let data: unknown;
      try { data = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? ''); } catch { return { error: 'failed' }; }
      if (event === 'done') {
        const result = data as TurnResult;
        keep(result.messages);
        return result;
      }
      if (event === 'error') return { error: (data as { error?: string } | null)?.error === 'assistant_busy' ? 'busy' : 'failed' };
      onEvent(data as TurnEvent);
    }
  }
}

/**
 * Streamed text as it may be shown: the trailing run of uuid characters is held
 * back until the next delta, so an id that has only half arrived — which the
 * redaction cannot yet recognise — is never painted.
 */
export const showable = (text: string) => text.replace(/[0-9a-f-]+$/i, '');

type Live = { doing: string | null; ran: Executed[]; text: string };
const idle: Live = { doing: null, ran: [], text: '' };
type Posted = Awaited<ReturnType<typeof postTurn>>;

/**
 * A throttled turn gets one automatic second try a moment later, with the same
 * transcript; `onWait` lets the panel say so meanwhile. A second "busy", or any
 * other failure, is the person's to retry.
 */
export async function postWithRetry(post: () => Promise<Posted>, onWait: (waiting: boolean) => void, delayMs = 2_000): Promise<Posted> {
  const first = await post();
  if (!('error' in first) || first.error !== 'busy') return first;
  onWait(true);
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  onWait(false);
  return post();
}

/** The questions and changes a new conversation offers; each is a message file key under `Assistant`. */
export const starterKeys = ['starterAssign', 'starterOpen', 'starterTomorrow', 'starterLeave'] as const;

/**
 * A few things to ask, shown only while the transcript is empty, so a person
 * learns the assistant also makes changes, not only answers. A tap puts the
 * text in the composer to edit and send; nothing is sent or run by itself.
 * Hook-free so a test can call it and the handler directly.
 */
export function Starters({ prompts, onPick }: { prompts: string[]; onPick: (text: string) => void }) {
  return (
    <ul className="flex flex-col items-start gap-2">
      {prompts.map((prompt) => (
        <li key={prompt}>
          <button type="button" onClick={() => onPick(prompt)} className={`${secondaryButtonClass} text-left`}>{prompt}</button>
        </li>
      ))}
    </ul>
  );
}

export type ConfirmOutcome =
  | { outcome: 'confirmed'; ran: Executed; result: unknown }
  | { outcome: 'unknown' }
  | { outcome: 'failed'; error: string; warnings?: string[] };

/**
 * Runs one confirmed write. The page under the panel reads server data, so
 * `refresh` (the route's `router.refresh`) runs once the write committed —
 * and after an unknown outcome too, since the write may have committed and
 * the page should show whichever state is true. A refusal changed nothing,
 * so nothing is refreshed; an unknown outcome is never retried here.
 */
export async function postConfirm(proposal: Proposal, refresh: () => void): Promise<ConfirmOutcome> {
  const response = await fetch('/api/assistant/confirm', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operation: proposal.operation, input: proposal.input }),
  }).catch(() => null);
  const body = await response?.json().catch(() => null) as { result?: unknown; ran?: Executed; error?: string; warnings?: string[] } | null;
  if (response?.ok && body?.ran) {
    refresh();
    return { outcome: 'confirmed', ran: body.ran, result: body.result };
  }
  if (!body) {
    // No answer reached the browser, so the write may or may not have committed.
    refresh();
    return { outcome: 'unknown' };
  }
  return { outcome: 'failed', error: body.error ?? 'service_unavailable', ...(body.warnings ? { warnings: body.warnings } : {}) };
}

export function AssistantPanel({ mobileQuick = false }: { mobileQuick?: boolean } = {}) {
  const t = useTranslations('Assistant');
  const locale = useLocale();
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const showProgress = useDelayedPending(busy);
  const progressId = useId();
  const [draft, setDraft] = useState('');
  const [live, setLive] = useState<Live>(idle);
  const [retrying, setRetrying] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = items.some((item) => item.kind === 'proposal' && item.state === 'pending');

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [items, busy, live]);

  const append = (...next: Item[]) => setItems((current) => [...current, ...next]);
  const settle = (proposal: Proposal, state: ProposalState) => setItems((current) => current.map((item) =>
    (item.kind === 'proposal' && item.proposal.toolUseId === proposal.toolUseId ? { ...item, state } : item)));

  async function turn(next: Message[]) {
    inFlight.current = true;
    setBusy(true);
    const post = async () => {
      const result = await postTurn(next, locale, setMessages, (event) => setLive((current) => (
        event.type === 'doing' ? { ...current, doing: event.operation }
          : event.type === 'ran' ? { ...current, doing: null, ran: [...current.ran, event.ran] }
            : { ...current, doing: null, text: current.text + event.delta })));
      // The live lines give way to the result, which says the same and is what counts.
      setLive(idle);
      return result;
    };
    try {
      const result = await postWithRetry(post, setRetrying);
      if ('error' in result) { append({ kind: 'note', note: result.error }); return; }
      append(
        ...result.ran.map((ran): Item => ({ kind: 'ran', ran })),
        ...(result.text ? [{ kind: 'assistant', text: result.text } as Item] : []),
        ...(result.proposal ? [{ kind: 'proposal', proposal: result.proposal, state: 'pending' } as Item] : []),
        ...(result.stopped ? [{ kind: 'note', note: result.stopped === 'rounds' ? 'stoppedRounds' : 'stoppedDeadline' } as Item] : []),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /** Sends the kept transcript again — it already ends with what the person asked, so nothing is retyped. */
  function retry() {
    if (inFlight.current) return;
    input.current?.focus();
    void turn(trimTranscript(messages));
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || inFlight.current || pending) return;
    setDraft('');
    // A tap on Send leaves focus on a button that is about to be disabled; the next question starts in the field.
    input.current?.focus();
    append({ kind: 'user', text });
    void turn(trimTranscript(withUserText(messages, text)));
  }

  /** Answers the proposal's tool call and lets the assistant carry on from the result. */
  function resolve(proposal: Proposal, content: string, isError: boolean) {
    void turn(trimTranscript(answerProposal(messages, proposal, content, isError)));
  }

  async function confirm(proposal: Proposal) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    // The refresh re-renders the page's server components; the panel's state is client state and stays.
    const done = await postConfirm(proposal, router.refresh);
    if (done.outcome === 'confirmed') {
      settle(proposal, 'confirmed');
      append({ kind: 'ran', ran: done.ran });
      // No result means the change ran but its output failed the schema; the server withholds it.
      resolve(proposal, JSON.stringify(done.result ?? { done: true, note: 'The change was made; its details are not available. Read them with a tool if you need them.' }), false);
      return;
    }
    if (done.outcome === 'unknown') {
      settle(proposal, 'unknown');
      resolve(proposal, JSON.stringify({
        outcome: 'unknown',
        note: 'No answer arrived after the person confirmed, so this change may or may not have run. Read the current state before proposing it again.',
      }), false);
      return;
    }
    settle(proposal, { failed: done.error });
    append({ kind: 'ran', ran: { operation: proposal.operation, outcome: done.error, count: null } });
    // A stale "Assign anyway" is refused with the rules as they are now, for the assistant to name.
    resolve(proposal, JSON.stringify({ error: done.error, ...(done.warnings ? { warnings: done.warnings } : {}) }), true);
  }

  function dismiss(proposal: Proposal) {
    if (inFlight.current) return;
    settle(proposal, 'dismissed');
    resolve(proposal, JSON.stringify({ dismissed: true, note: 'The person dismissed this change; do not retry it unless asked.' }), false);
  }

  // What a streaming turn has shown so far, drawn like the items it becomes.
  const liveText = showable(live.text);
  const liveItems: Item[] = [
    ...live.ran.map((ran): Item => ({ kind: 'ran', ran })),
    ...(liveText.trim() ? [{ kind: 'assistant', text: liveText.trim() } as Item] : []),
  ];
  const doing = live.doing && `doing_${key(live.doing)}`;

  const ranLine = (ran: Executed) => {
    if (ran.outcome !== 'ok') return t('ranFailed', { operation: ran.operation, code: ran.outcome });
    const name = `ran_${key(ran.operation)}`;
    return t.has(name) ? t(name, { count: ran.count ?? 0 }) : t('ranGeneric', { operation: ran.operation });
  };

  return (
    <Panel
      title={t('title')}
      trigger={<><Sparkle size={22} {...icon} /><span className="sr-only lg:not-sr-only">{t('open')}</span></>}
      triggerClassName={`${triggerClass} gap-1 text-sm ${mobileQuick ? 'max-sm:hidden' : ''}`}
      param={mobileQuick ? 'ask' : undefined}
      footer={(
        <form onSubmit={send} className="flex items-end gap-2">
          {/* `min-w-0`: a flex item never shrinks below its content, and the long
              Estonian placeholder otherwise collapses the field to a stub at 390 px. */}
          <label className="min-w-0 flex-1">
            <span className="sr-only">{t('placeholder')}</span>
            {/* Never disabled — while a turn runs or a proposal waits — so focus and a phone's keyboard stay; sending is what waits. */}
            <input
              ref={input}
              aria-describedby={busy ? progressId : undefined}
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={pending ? t('confirmPending') : t('placeholder')}
              autoComplete="off"
              enterKeyHint="send"
              className={`${fieldClass} w-full`}
            />
          </label>
          {/* The kit button is full width; `w-auto!` is needed because a plain `w-auto` loses to it in the stylesheet order. */}
          <button type="submit" disabled={busy || pending || !draft.trim()} className={`${buttonClass} w-auto! shrink-0`}>{t('send')}</button>
        </form>
      )}
    >
      {/* Announce the conversation when it settles, without reading each streaming delta. */}
      <div role="log" aria-live="polite" aria-busy={busy} aria-label={t('title')} className="flex flex-col gap-4 text-base">
        {items.length === 0 && (
          <>
            <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('intro')}</p>
            <Starters prompts={starterKeys.map((name) => t(name))} onPick={(text) => { setDraft(text); input.current?.focus(); }} />
          </>
        )}
        {[...items, ...liveItems].map((item, index) => {
          switch (item.kind) {
            case 'user':
              return <p key={index} className="ml-8 self-end rounded-md bg-zinc-200 px-3 py-2 whitespace-pre-wrap dark:bg-zinc-800"><span className="sr-only">{t('you')}: </span>{item.text}</p>;
            case 'assistant':
              return <div key={index} className="mr-4 flex flex-col gap-2"><span className="sr-only">{t('olek')}: </span><Markdown text={redactUuids(item.text, t('redacted'))} /></div>;
            case 'ran':
              return (
                <p key={index} className="flex items-start gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                  {item.ran.outcome === 'ok' ? <CheckCircle size={18} className="mt-0.5 shrink-0" {...icon} /> : <WarningCircle size={18} className="mt-0.5 shrink-0" {...icon} />}
                  <span><span className="sr-only">{t('ranLabel')}: </span>{ranLine(item.ran)}</span>
                </p>
              );
            case 'note':
              return (
                <div key={index} className="flex flex-col items-start gap-2">
                  <p className="flex items-start gap-2 text-sm text-red-700 dark:text-red-300">
                    <WarningCircle size={18} className="mt-0.5 shrink-0" {...icon} /><span>{t(item.note)}</span>
                  </p>
                  {(item.note === 'failed' || item.note === 'busy') && index === items.length - 1 && !busy && (
                    <button type="button" onClick={retry} className={secondaryButtonClass}>{t('retry')}</button>
                  )}
                </div>
              );
            case 'proposal': {
              const { proposal, state } = item;
              return <ProposalCard key={index} proposal={proposal} state={state} busy={busy} onConfirm={confirm} onDismiss={dismiss} />;
            }
          }
        })}
        {busy && <p id={progressId} className={showProgress ? 'text-sm text-zinc-600 dark:text-zinc-400' : 'sr-only'}>
          {retrying ? t('retrying') : doing && t.has(doing) ? t(doing) : t('working')}
        </p>}
        <div ref={end} />
      </div>
    </Panel>
  );
}
