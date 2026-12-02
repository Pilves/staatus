'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { CoverCandidate, CoverRequestView } from '../../server/cover';
import type { DraftWarning } from '../../server/draft';
import { dayFormat } from '@/lib/i18n/dates';

const action = 'inline-flex min-h-11 items-center rounded-md text-sm font-medium text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-wait';
const muted = 'text-xs leading-5 text-zinc-600 dark:text-zinc-400';

/** Error codes this leaf has words for; anything else reads as `unavailable`. */
const known = new Set([
  'shift_unavailable', 'shift_in_past', 'shift_already_filled', 'already_asked', 'not_eligible', 'cover_expired', 'cover_closed',
  'not_accepted', 'not_pending', 'changed', 'erased', 'period_not_draft', 'shift_overlap', 'forbidden', 'not_found',
]);

type Read = { candidates: CoverCandidate[]; requests: CoverRequestView[]; shift: { periodId: string; shiftId: string }; window?: { timeZone: string } };
/** A confirmation waiting on the manager: a draft to start, or rules to acknowledge by name. */
type Pending = { id: string; name: string; createDraft: boolean; warnings: DraftWarning[] };

class Refused extends Error {
  constructor(readonly code: string, readonly body: Record<string, unknown>) { super(code); }
}

async function call(url: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    cache: 'no-store', credentials: 'same-origin', method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Refused(typeof result.error === 'string' ? result.error : 'unavailable', result);
  return result;
}

/**
 * Ask to cover (ADR 0068) for one open shift, from Overview's selected day and
 * the schedule's shift panel: the ranked people, Ask, each request's status,
 * Withdraw, and Confirm with the same draft and rule questions Find someone
 * asks. Only this leaf fetches; a pending or accepted request fills nothing, so
 * the counts around it do not move until a confirmation.
 *
 * `periodId`/`shiftId` are the shift as the surface shows it, published or the
 * next version's draft copy; the read answers with the published shift to ask about.
 */
export function AskToCover({ periodId, shiftId }: { periodId: string; shiftId: string }) {
  const t = useTranslations('CoverRequests');
  const reasons = useTranslations('ManagerDay');
  const locale = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ name: string; periodId: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [all, setAll] = useState(false);
  const running = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);

  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(null);
    try { await work(); }
    catch (cause) {
      const code = cause instanceof Refused ? cause.code : 'unavailable';
      setError(known.has(code) ? code : 'unavailable');
    } finally { running.current = false; setBusy(false); }
  }
  const load = async () => setRead(await call(`/api/owner/periods/${periodId}/shifts/${shiftId}/cover`) as unknown as Read);

  function show() {
    setOpen(true); setNotice(null); setConfirmed(null); setPending(null); setRead(null);
    void run(load);
  }
  const ask = (person: CoverCandidate) => run(async () => {
    if (!read) return;
    await call(`/api/owner/periods/${read.shift.periodId}/shifts/${read.shift.shiftId}/cover`, { employeeId: person.id });
    setNotice(t('asked', { name: person.name }));
    await load();
  });
  const withdraw = (request: CoverRequestView) => run(async () => {
    setNotice(null);
    await call(`/api/owner/cover-requests/${request.id}`, { decision: 'withdraw' });
    await load();
  });
  const confirm = (next: Pending) => run(async () => {
    setNotice(null);
    try {
      const result = await call(`/api/owner/cover-requests/${next.id}`, {
        decision: 'confirm', createDraft: next.createDraft, acknowledge: next.warnings,
      });
      setPending(null); setRead(null);
      setConfirmed({ name: next.name, periodId: String(result.periodId) });
      // Overview's counts and the calendar's cell follow the draft that now holds the person.
      router.refresh();
    } catch (cause) {
      if (cause instanceof Refused && cause.code === 'draft_required') { setPending({ ...next, createDraft: true }); return; }
      const warnings = cause instanceof Refused && Array.isArray(cause.body.warnings) ? cause.body.warnings as DraftWarning[] : [];
      if (cause instanceof Refused && cause.code === 'candidate_unavailable' && warnings.length > 0) { setPending({ ...next, warnings }); return; }
      setPending(null);
      throw cause;
    }
  });

  const when = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: read?.window?.timeZone ?? 'UTC' });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const names = new Map(read?.candidates.map((person) => [person.id, person.name]) ?? []);
  const candidates = read?.candidates ?? [];
  const shown = all ? candidates : candidates.slice(0, 5);
  const undecided = (request: CoverRequestView) => request.status === 'pending' || request.status === 'accepted';

  return (
    <div className="mt-1">
      <button ref={toggle} type="button" className={action} aria-expanded={open} onClick={() => (open ? setOpen(false) : show())}>{t('askToCover')}</button>
      <div role="status" aria-live="polite">
        {confirmed && <p className="mt-2 rounded-md bg-emerald-50 p-3 text-sm text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100">
          {t('confirmed', { name: confirmed.name })}{' '}
          <Link href={`/owner/periods/${confirmed.periodId}`} className={action}>{t('reviewPublish')}</Link>
        </p>}
        {open && notice && <p className="mt-2 text-sm">{notice}</p>}
      </div>
      {open && (
        <section aria-label={t('title')} aria-busy={busy} className="mt-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-700">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium">{t('title')}</h4>
            <button type="button" className={action} onClick={() => { setOpen(false); toggle.current?.focus(); }}>{t('close')}</button>
          </div>
          <p className={muted}>{t('help')}</p>
          {busy && !read && <p className="mt-2 text-sm">{t('loading')}</p>}
          {error && <div role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
            <p>{t(`error_${error}`)}</p>
            <button type="button" className={action} disabled={busy} onClick={show}>{t('refresh')}</button>
          </div>}

          {pending && <div role="group" aria-labelledby="cover-pending" className="mt-3 rounded-md border border-amber-600 p-3 text-sm dark:border-amber-500">
            {pending.warnings.length > 0
              ? <>
                <p id="cover-pending" className="font-medium">{t('breaks', { name: pending.name, count: pending.warnings.length })}</p>
                <ul className="mt-1 list-disc pl-5">{pending.warnings.map((rule) => <li key={rule}>{reasons(`reason_${rule}`)}</li>)}</ul>
              </>
              : <p id="cover-pending" className="font-medium">{t('draftQuestion')}</p>}
            <div className="mt-2 flex flex-wrap gap-x-4">
              <button type="button" className={action} disabled={busy} aria-busy={busy} onClick={() => confirm(pending)}>
                {t(pending.warnings.length > 0 ? 'confirmAnyway' : 'confirmDraft')}
              </button>
              <button type="button" className={action} disabled={busy} onClick={() => setPending(null)}>{t('cancel')}</button>
            </div>
          </div>}

          {read && read.requests.length > 0 && <>
            <h5 className="mt-3 text-sm font-medium">{t('requests')}</h5>
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-700">
              {read.requests.map((request) => <li key={request.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3">
                  <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{request.employeeName}</span>
                  <span className="text-xs font-medium">{t(`status_${request.status}`)}</span>
                </div>
                {undecided(request) && <p className={muted}>{t('expires', { time: when.format(new Date(request.expiresAt)) })}</p>}
                {undecided(request) && <div className="flex flex-wrap gap-x-4">
                  {request.status === 'accepted' && <button type="button" className={action} disabled={busy} aria-busy={busy}
                    aria-label={t('confirmName', { name: request.employeeName })}
                    onClick={() => confirm({ id: request.id, name: request.employeeName, createDraft: false, warnings: [] })}>{t('confirm')}</button>}
                  <button type="button" className={action} disabled={busy} aria-label={t('withdrawName', { name: request.employeeName })}
                    onClick={() => withdraw(request)}>{t('withdraw')}</button>
                </div>}
              </li>)}
            </ul>
          </>}

          {read && <>
            <h5 className="mt-3 text-sm font-medium">{t('people')}</h5>
            {candidates.length === 0 && <p className="text-sm">{t('noPeople')}</p>}
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-700">
              {shown.map((person) => <li key={person.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3">
                  <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{names.get(person.id)}</span>
                  {person.request
                    ? <span className="text-xs font-medium">{t(`status_${person.request.status}`)}</span>
                    : person.canAsk
                      ? <button type="button" className={action} disabled={busy} aria-busy={busy} aria-label={t('askName', { name: person.name })} onClick={() => ask(person)}>{t('ask')}</button>
                      : <span className={muted}>{t('noLogin')}</span>}
                </div>
                {person.reason && <p className={muted}>{reasons(`reason_${person.reason}`)}</p>}
                <p className={muted}>{t('hoursAfter', { hours: number.format(person.hoursAfter) })}</p>
              </li>)}
            </ul>
            {!all && candidates.length > shown.length && <button type="button" className={action} onClick={() => setAll(true)}>{t('allPeople', { count: candidates.length })}</button>}
          </>}
        </section>
      )}
    </div>
  );
}
