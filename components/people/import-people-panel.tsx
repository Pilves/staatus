'use client';

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Panel, usePanel, usePanelDirty } from '@/components/kit/panel';
import { IMPORT_MAX_CHARS } from '@/lib/people/input';
import type { ImportRow } from '@/lib/people/import';
import { importSignature, sheetAsCsv } from '@/lib/people/import-text';
import { readXlsx } from '@/lib/people/xlsx';
import { buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, secondaryButtonClass } from '../kit/form-kit';

type Problem = 'importNeedsText' | 'importTooLarge' | 'importUnreadable' | 'importNothingReady'
  | 'import_empty' | 'import_columns' | 'import_too_many_rows' | 'import_stale' | 'import_pay_columns'
  | 'invalidRequest' | 'unauthorized' | 'forbidden' | 'unavailable';
type Step = { kind: 'edit' } | { kind: 'preview'; rows: ImportRow[] };

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const fileCodes = ['import_empty', 'import_columns', 'import_too_many_rows', 'import_stale', 'import_pay_columns'];
/** Rows the confirm will write: ready, and adding someone or changing something. */
const writes = (rows: ImportRow[]) => rows.filter((row) => row.errors.length === 0 && row.action !== 'unchanged');

async function post(url: string, body: unknown) {
  try {
    const response = await fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, result };
  } catch {
    return { ok: false, status: 0, result: null };
  }
}

function problemOf(status: number, code: unknown): Problem {
  if (typeof code === 'string' && fileCodes.includes(code)) return code as Problem;
  return status === 400 ? 'invalidRequest' : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'unavailable';
}

/**
 * Excel in an Estonian locale saves "CSV" as Windows-1257, not UTF-8; a byte
 * sequence that is not valid UTF-8 is read that way instead of as mojibake.
 */
async function readText(file: File) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1257').decode(bytes);
  }
}

/**
 * "Import people": paste or pick a CSV or Excel file, check
 * it, then save the rows that are ready. A row matched to someone already here
 * changes them; "Download everyone" gives the file to edit for that. The check
 * writes nothing; the save re-checks the same text on the server and writes
 * every ready row in one transaction, or none. A finished import closes the
 * panel and says what it did on the page. A location manager's import takes
 * no pay columns, and the help says so.
 */
export function ImportPeoplePanel({ templateHref, templateName, exportHref, owner }: { templateHref: string; templateName: string; exportHref: string; owner: boolean }) {
  const t = useTranslations('OwnerEmployees');
  const formId = useId();
  const [step, setStep] = useState<Step>({ kind: 'edit' });
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState('');
  const ready = step.kind === 'preview' ? writes(step.rows).length : 0;

  return (
    <>
      <Panel
        title={t('importTitle')}
        trigger={t('import')}
        // On a phone People's ⋯ menu opens it through `?import=1` instead.
        triggerClassName={`${secondaryButtonClass} max-sm:hidden`}
        param="import"
        footer={(
          <button type="submit" form={formId} disabled={pending || (step.kind === 'preview' && ready === 0)} aria-busy={pending} className={buttonClass}>
            {step.kind === 'edit' ? t(pending ? 'importChecking' : 'importCheck')
              : pending ? t('importAdding') : t('importConfirm', { count: ready })}
          </button>
        )}
      >
        <ImportForm id={formId} step={step} setStep={setStep} onPending={setPending}
          onDone={(created, updated, invited) => setDone(t('importDone', { created, updated, invited }))}
          templateHref={templateHref} templateName={templateName} exportHref={exportHref} owner={owner} />
      </Panel>
      {/* sr-only is absolutely positioned, so it takes no cell in the page's button grid. */}
      <p role="status" className="sr-only">{done}</p>
    </>
  );
}

function ImportForm({ id, step, setStep, onPending, onDone, templateHref, templateName, exportHref, owner }: {
  id: string; step: Step; setStep: (step: Step) => void; onPending: (pending: boolean) => void;
  onDone: (created: number, updated: number, invited: number) => void; templateHref: string; templateName: string; exportHref: string; owner: boolean;
}) {
  const t = useTranslations('OwnerEmployees');
  const router = useRouter();
  const [csv, setCsv] = useState('');
  const [invite, setInvite] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const busy = useRef(false);
  const { close } = usePanel();
  usePanelDirty(csv.trim() !== '');
  // The step outlives this form, which unmounts whenever the panel closes; the
  // text it checked does not, so the next open starts from the text again.
  useEffect(() => () => setStep({ kind: 'edit' }), [setStep]);

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setProblem(null);
    setStep({ kind: 'edit' });
    try {
      if (!/\.xlsx$/i.test(file.name)) return setCsv(await readText(file));
      // The check reads text, so the sheet holding the people becomes CSV here.
      const text = sheetAsCsv(await readXlsx(new Uint8Array(await file.arrayBuffer())));
      if (text === null) return setProblem('import_columns');
      setCsv(text);
    } catch {
      setProblem('importUnreadable');
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    if (!csv.trim()) return setProblem('importNeedsText');
    if (csv.length > IMPORT_MAX_CHARS) return setProblem('importTooLarge');
    busy.current = true;
    onPending(true);
    setProblem(null);
    const ready = step.kind === 'preview' ? writes(step.rows) : [];
    const { ok, status, result } = step.kind === 'edit'
      ? await post('/api/owner/employees/import/preview', { csv })
      : await post('/api/owner/employees/import', {
        csv, invite: invite && ready.some((row) => row.action === 'create' && row.email),
        expected: importSignature(ready),
      });
    busy.current = false;
    onPending(false);

    // A stale preview comes back with the fresh rows to show instead.
    if (Array.isArray(result?.rows)) {
      const rows = result.rows as ImportRow[];
      setStep({ kind: 'preview', rows });
      if (!ok) return setProblem(problemOf(status, result.error));
      if (writes(rows).length === 0) setProblem('importNothingReady');
      return;
    }
    if (!ok || typeof result?.created !== 'number') return setProblem(problemOf(status, result?.error));
    onDone(result.created, Number(result.updated) || 0, Number(result.invited) || 0);
    router.refresh();
    close();
  }

  const problemText = problem && (
    <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(problem)}</p>
  );

  if (step.kind === 'preview') {
    const valid = step.rows.filter((row) => row.errors.length === 0);
    const count = (action: ImportRow['action']) => valid.filter((row) => row.action === action).length;
    const withEmail = valid.filter((row) => row.action === 'create' && row.email).length;
    return (
      <form id={id} onSubmit={submit} className="space-y-5">
        <p role="status" className="text-base leading-7">
          {t('importSummary', { created: count('create'), updated: count('update'), unchanged: count('unchanged'), problems: step.rows.length - valid.length })}
        </p>
        {problemText}
        {withEmail > 0 && (
          <label className={checkboxLabelClass}>
            <input type="checkbox" checked={invite} className={checkboxClass}
              onChange={(event) => setInvite(event.target.checked)} />
            {t('importInvite', { count: withEmail })}
          </label>
        )}
        <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
          {step.rows.map((row) => {
            const { minWeeklyHours: min, maxWeeklyHours: max } = row;
            const hours = min !== null && max !== null ? t('hoursRange', { min, max })
              : min !== null ? t('hoursMin', { min }) : max !== null ? t('hoursMax', { max }) : '';
            const detail = [row.email, row.roles.join(', '), row.locations.join(', '), hours].filter(Boolean).join(' · ');
            const ok = row.errors.length === 0;
            return (
              <li key={row.line} className="py-2 text-sm leading-6">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-zinc-600 tabular-nums dark:text-zinc-400">{t('importRow', { line: row.line })}</span>
                  <span className="font-medium [overflow-wrap:anywhere]">{`${row.firstName} ${row.lastName}`.trim()}</span>
                </p>
                {detail && <p className="text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{detail}</p>}
                {ok ? (
                  <p className="flex items-center gap-1.5"><CheckCircle size={16} {...icon} />
                    {row.action === 'create' ? t('importNew') : row.action === 'unchanged' ? t('importUnchanged')
                      : t('importUpdate', { changes: row.changes.map((change) => t(`importChange_${change}`)).join(', ') })}
                  </p>
                ) : (
                  <ul className="text-red-700 dark:text-red-300">
                    {row.errors.map((error) => (
                      <li key={`${error.code}-${error.value ?? ''}`} className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
                        <WarningCircle size={16} className="mt-1 shrink-0" {...icon} />
                        {t(`importError_${error.code}`, { value: error.value ?? '' })}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        <button type="button" onClick={() => { setProblem(null); setStep({ kind: 'edit' }); }} className={secondaryButtonClass}>
          {t('importEdit')}
        </button>
      </form>
    );
  }

  return (
    <form id={id} onSubmit={submit} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <p className="text-base leading-7">{t('importIntro')}</p>
      <p className={helpClass}>{t(owner ? 'importColumns' : 'importColumnsManager')}</p>
      <div className="flex flex-wrap gap-x-6">
        <a href={templateHref} download={templateName} className={linkClass}>{t('importTemplate')}</a>
        <a href={exportHref} download className={linkClass}>{t('importExport')}</a>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-file`} className={labelClass}>{t('importFile')}</label>
        <input id={`${id}-file`} type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => void pick(event)}
          className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:border-zinc-500 file:bg-transparent file:px-4 file:text-sm file:font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-csv`} className={labelClass}>{t('importPaste')}</label>
        <textarea id={`${id}-csv`} rows={10} spellCheck={false} value={csv}
          onChange={(event) => { setCsv(event.target.value); setProblem(null); }}
          className={`${fieldClass} font-mono text-sm`} />
      </div>
      {problemText}
    </form>
  );
}
