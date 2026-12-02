'use client';

import { DownloadSimple, FloppyDisk, Info, Plus } from '@phosphor-icons/react';
import { icon } from '../icon';
import motion from './people-motion.module.css';
import { Fragment, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { ImportRow } from '@/lib/people/import';
import { importSignature, sheetAsCsv } from '@/lib/people/import-text';
import { ListCell } from './list-cell';
import { buttonClass, checkboxClass, checkboxLabelClass, secondaryButtonClass } from '../kit/form-kit';

const BLANK_ROWS = 3;
/**
 * Each column wide enough for its usual content, so the grid fits a desktop
 * window. A manager's grid stops before the pay columns, which
 * come last, so the widths still line up.
 */
const WIDTHS = ['min-w-28', 'min-w-28', 'min-w-48', 'min-w-28', 'min-w-40', 'min-w-40', 'min-w-16', 'min-w-16', 'min-w-28', 'min-w-20', 'min-w-20', 'min-w-20'];

export type TableRow = { id: string; cells: string[] };
type Row = { key: string; id: string | null; cells: string[]; original: string[] };

const blank = (n: number, columns: number): Row => ({ key: `new-${n}`, id: null, cells: Array(columns).fill(''), original: Array(columns).fill('') });
const fromInitial = (initial: TableRow[], columns: number): Row[] => [
  ...initial.map((row) => ({ key: row.id, id: row.id, cells: row.cells, original: row.cells })),
  ...Array.from({ length: BLANK_ROWS }, (_, index) => blank(index, columns)),
];
const changed = (row: Row) => row.cells.some((cell, column) => cell.trim() !== row.original[column].trim());

async function post(url: string, body: unknown) {
  try {
    const response = await fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { ok: response.ok, result: await response.json().catch(() => null) as Record<string, unknown> | null };
  } catch {
    return { ok: false, result: null };
  }
}

/**
 * People as a spreadsheet: every person a row, every field a cell.
 * Type, or paste a block straight from Excel or Google Sheets. Save sends only
 * the changed and new rows through the team import — its checks, its single
 * transaction, its "update by ID" — so the grid adds no write path of its own.
 * Nothing is saved while any changed row has a problem. A role or location the
 * business lacks is added by an owner's save, and the message says which; a
 * location manager's names one that exists.
 */
export function PeopleTable({ initial, headers, roles, locations, owner }: {
  initial: TableRow[]; headers: string[]; roles: string[]; locations: string[];
  /** Adds missing roles and locations on save; the owner's alone. */
  owner: boolean;
}) {
  /** First name … the last column before the trailing ID. */
  const COLUMNS = headers.length - 1;
  const t = useTranslations('PeopleTable');
  const locale = useLocale();
  const people = useTranslations('OwnerEmployees');
  const router = useRouter();
  const [results, setResults] = useState<Map<string, ImportRow>>(new Map());
  const [rows, setRows] = useState<Row[]>(() => fromInitial(initial, COLUMNS));
  // A save refreshes the page; the saved values, and the new people's IDs,
  // arrive as a new `initial`, which replaces the grid but keeps the message.
  const [sort, setSort] = useState<{ column: number; direction: 'ascending' | 'descending' } | null>(null);
  const [shown, setShown] = useState(initial);
  if (shown !== initial) {
    setShown(initial);
    setRows(fromInitial(initial, COLUMNS));
    setResults(new Map());
    setSort(null);
  }
  const [invite, setInvite] = useState(true);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const nextKey = useRef(BLANK_ROWS);
  const table = useRef<HTMLTableElement>(null);
  const dirty = rows.filter(changed);

  function sortColumn(column: number) {
    const direction = sort?.column === column && sort.direction === 'ascending' ? 'descending' : 'ascending';
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    setSort({ column, direction });
    setRows(current => {
      const existing = current.filter(row => row.id !== null);
      const newRows = current.filter(row => row.id === null);
      existing.sort((a, b) => {
        const left = a.cells[column].trim(); const right = b.cells[column].trim();
        if (!left || !right) return left ? -1 : right ? 1 : 0;
        const order = collator.compare(left, right);
        return direction === 'ascending' ? order : -order;
      });
      return [...existing, ...newRows];
    });
  }

  // Leaving with unsaved cells asks first, as closing a dirty panel does.
  useEffect(() => {
    if (dirty.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty.length]);

  function write(updates: { row: number; column: number; value: string }[]) {
    setMessage(null);
    setRows((current) => {
      const next = current.map((row) => ({ ...row, cells: [...row.cells] }));
      for (const { row, column, value } of updates) {
        while (next.length <= row) next.push(blank(nextKey.current++, COLUMNS));
        next[row].cells[column] = value;
      }
      // There is always an empty row to type into at the bottom.
      if (next.at(-1)!.cells.some((cell) => cell.trim())) next.push(blank(nextKey.current++, COLUMNS));
      return next;
    });
    setResults((current) => {
      const next = new Map(current);
      for (const { row } of updates) next.delete(rows[row]?.key ?? '');
      return next;
    });
  }

  // A block copied from a spreadsheet arrives as tab-separated lines; it fills
  // the grid from the cell it is pasted into, adding rows as it needs them.
  function paste(event: ClipboardEvent<HTMLInputElement>, row: number, column: number) {
    const text = event.clipboardData.getData('text/plain');
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return;
    event.preventDefault();
    const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
    write(lines.flatMap((line, down) => line.split('\t').map((value, across) => ({ row: row + down, column: column + across, value: value.trim() })))
      .filter((update) => update.column < COLUMNS));
  }

  function move(event: KeyboardEvent<HTMLInputElement>, row: number, column: number) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    table.current?.querySelector<HTMLInputElement>(`[data-cell="${row + (event.shiftKey ? -1 : 1)}-${column}"]`)?.focus();
  }

  async function save() {
    if (pending || dirty.length === 0) return;
    setPending(true);
    setMessage(null);
    // The import's own file: localized headers it reads back, then each changed row with its ID.
    const csv = sheetAsCsv([{ name: '', rows: [headers, ...dirty.map((row) => [...row.cells, row.id ?? ''])] }]) ?? '';
    const checked = await post('/api/owner/employees/import/preview', { csv, createMissing: owner });
    const checkedRows = Array.isArray(checked.result?.rows) ? checked.result.rows as ImportRow[] : null;
    if (!checked.ok || !checkedRows) return finish(people(checked.result?.error === 'import_too_many_rows' ? 'importTooLarge' : 'unavailable'), true);
    setResults(new Map(checkedRows.map((result, index) => [dirty[index].key, result])));
    const problems = checkedRows.filter((result) => result.errors.length > 0).length;
    if (problems > 0) return finish(t('fix', { count: problems }), true);
    const expected = importSignature(checkedRows);
    if (expected.length === 0) {
      setRows((current) => current.map((row) => ({ ...row, original: row.cells })));
      return finish(t('nothingChanged'), false);
    }

    const saved = await post('/api/owner/employees/import', { csv, createMissing: owner, invite: invite && checkedRows.some((row) => row.action === 'create' && row.email), expected });
    if (!saved.ok || typeof saved.result?.created !== 'number') {
      return finish(people(saved.result?.error === 'import_stale' ? 'import_stale' : 'unavailable'), true);
    }
    const added = (key: 'roles' | 'locations', names: unknown) => Array.isArray(names) && names.length ? ` ${t(key === 'roles' ? 'addedRoles' : 'addedLocations', { count: names.length, names: names.join(', ') })}` : '';
    finish(people('importDone', { created: saved.result.created, updated: Number(saved.result.updated) || 0, invited: Number(saved.result.invited) || 0 })
      + added('roles', saved.result.newRoles) + added('locations', saved.result.newLocations), false);
    router.refresh();
  }

  function finish(text: string, error: boolean) {
    setPending(false);
    setMessage({ text, error });
  }


  return (
    <div className={`${motion.surface} mt-6 space-y-4`}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className={checkboxLabelClass}>
          <input type="checkbox" checked={invite} onChange={(event) => setInvite(event.target.checked)} className={checkboxClass} />
          {t('invite')}
        </label>
        <button type="button" onClick={() => write([{ row: rows.length + BLANK_ROWS - 1, column: 0, value: '' }])} className={`inline-flex items-center gap-2 ${secondaryButtonClass}`}>
          <Plus {...icon} /> {t('addRows')}
        </button>
        {/* The saved records, in the file the team import reads back. Styled as a button: it sits in the toolbar. */}
        <a href="/api/owner/employees/export.xlsx" download className={`inline-flex items-center gap-2 ${secondaryButtonClass}`}>
          <DownloadSimple {...icon} /> {people('importExport')}
        </a>
        <details data-people-motion className="text-sm">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-accent"><Info {...icon} size={20} />{t('tableHelp')}</summary>
          <p className="max-w-prose leading-6">{t('tableHelpText')}</p>
        </details>
        {(dirty.length > 0 || pending) && <button type="button" onClick={() => void save()} disabled={pending} aria-busy={pending} className={`${buttonClass} inline-flex items-center justify-center gap-2`}>
          <FloppyDisk {...icon} /> {pending ? t('saving') : t('save', { count: dirty.length })}
        </button>}
      </div>
      <p role="status" aria-live="polite" className={`text-sm leading-6 ${message?.error ? 'text-red-700 dark:text-red-300' : ''}`}>{message?.text}</p>
      {/* Wide on a phone by nature; it scrolls inside its own box, never the page. */}
      <div className="overflow-x-auto rounded-md border border-zinc-300 dark:border-zinc-700">
        <table ref={table} className="w-full border-collapse text-sm">
          <thead className="bg-zinc-100 align-bottom dark:bg-zinc-900">
            <tr>
              <th scope="col" className="w-10 px-2 py-2 text-right font-normal text-zinc-600 dark:text-zinc-400">#</th>
              <th scope="col" className="px-2 py-2 text-left font-medium">{t('status')}</th>
              {/* The header keeps the column's name; only the button carries the action. */}
              {headers.slice(0, COLUMNS).map((header, column) => (
                <th key={header} scope="col" aria-label={header} aria-sort={sort?.column === column ? sort.direction : undefined} className="border-l border-zinc-300 px-2 py-2 text-left font-medium dark:border-zinc-700">
                  <div className="flex items-center whitespace-nowrap">
                    <button type="button" disabled={pending} onClick={() => sortColumn(column)} aria-label={t('sortBy', { column: header })} className="inline-flex min-h-11 items-center gap-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60">
                      {header}<span aria-hidden="true">{sort?.column === column ? (sort.direction === 'ascending' ? '↑' : '↓') : '↕'}</span>
                    </button>
                    {(column === 4 || column === 5 || (owner && column >= 9 && column <= 11)) && (
                      <details data-people-motion className="text-sm font-normal">
                        <summary title={t('columnHelp', { column: header })} aria-label={t('columnHelp', { column: header })} className="inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-accent"><Info {...icon} size={20} /></summary>
                        <p className="max-w-48 whitespace-normal leading-6">{column === 4 ? t(owner ? 'rolesOwnerHelp' : 'rolesManagerHelp') : column === 5 ? t(owner ? 'locationsOwnerHelp' : 'locationsManagerHelp') : t(column === 11 ? 'hoursHelp' : 'payHelp')}</p>
                      </details>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const errors = results.get(row.key)?.errors ?? [];
              return (
                <Fragment key={row.key}>
                  <tr className="border-t border-zinc-200 dark:border-zinc-800">
                    <th scope="row" className="px-2 py-2 text-right font-normal text-zinc-600 tabular-nums dark:text-zinc-400">{index + 1}</th>
                    <td className={`px-2 py-2 leading-6 whitespace-nowrap ${errors.length ? 'text-red-700 dark:text-red-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
                      {errors.length ? t('problem') : changed(row) ? (row.id ? t('changed') : t('new')) : ''}
                    </td>
                    {row.cells.map((cell, column) => {
                      const edited = cell.trim() !== row.original[column].trim();
                      const shared = {
                        value: cell,
                        'data-cell': `${index}-${column}`,
                        'aria-label': t('cell', { column: headers[column], row: index + 1 }),
                        onPaste: (event: ClipboardEvent<HTMLInputElement>) => paste(event, index, column),
                        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => move(event, index, column),
                        className: `block min-h-11 w-full px-2 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${edited ? 'bg-amber-100 dark:bg-amber-900/50' : 'bg-transparent'} ${WIDTHS[column]}`,
                        // The width comes from the column, not the browser's default of 20 characters.
                        size: 1,
                      };
                      const onChange = (value: string) => write([{ row: index, column, value }]);
                      return (
                        <td key={column} className="border-l border-zinc-200 p-0 dark:border-zinc-800">
                          {column === 4 || column === 5
                            ? <ListCell {...shared} onChange={onChange} options={column === 4 ? roles : locations} listLabel={t('suggestions')} newHint={(name) => (owner ? t(column === 4 ? 'newRole' : 'newLocation', { name })
                              : people(column === 4 ? 'importError_unknown_role' : 'importError_unknown_location', { value: name }))} />
                            : <input {...shared} onChange={(event) => onChange(event.target.value)} />}
                        </td>
                      );
                    })}
                  </tr>
                  {/* Under the row and from the left edge, so it is in view however far the table is scrolled. */}
                  {errors.length > 0 && (
                    <tr>
                      <td colSpan={COLUMNS + 2} className="px-2 pb-2">
                        <ul className="sticky left-2 w-fit text-red-700 dark:text-red-300">{errors.map((error) => (
                          <li key={`${error.code}-${error.value ?? ''}`}>{people(`importError_${error.code}`, { value: error.value ?? '' })}</li>
                        ))}</ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
