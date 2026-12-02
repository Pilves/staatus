'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FilePdf, Paperclip, WarningCircle, X } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { usePanelPending } from '@/components/kit/panel';
import { secondaryButtonClass } from '@/components/kit/form-styles';
import { exitShell } from './motion';
import styles from './motion.module.css';
import {
  BUSINESS_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, MAX_IMAGE_INPUT_BYTES, MAX_PDF_BYTES,
} from '../attachment-limits';
import type { AttachmentView } from '../server/attachments';

// Files on a task in its peek (§3d.8): paste with Ctrl/⌘+V anywhere while the
// peek is open, drop anywhere on it, or pick. Each upload shows its progress
// and, if refused, why, where it was. The server decides; the checks here only
// spare a doomed upload.

type Upload = { key: string; name: string; progress: number | null; error: string | null };

const MiB = 1024 * 1024;
const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'application/pdf']);
// Browsers name a pasted bitmap generically; a screenshot has no name of its own.
const GENERIC = /^image\.(png|jpe?g|gif|webp)$/i;

/** The files a paste or drop carries; text alone carries none. */
function filesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  const items = [...data.items].filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter((file): file is File => file !== null);
  return items.length > 0 ? items : [...data.files];
}

/** Whatever refuses a file before it is sent: its type, its size. */
function precheck(file: File): string | null {
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (file.type !== '' && !ACCEPTED.has(file.type)) return 'unsupported_type';
  return file.size > (pdf ? MAX_PDF_BYTES : MAX_IMAGE_INPUT_BYTES) ? 'too_large' : null;
}

export function TaskAttachments({ taskId, files, readOnly, onFiles }: {
  taskId: string;
  /** The task's files from the panel's read of the task. */
  files: AttachmentView[];
  readOnly: boolean;
  /** Shows an upload or removal at once; the panel then reads the task again. */
  onFiles: (change: (list: AttachmentView[]) => AttachmentView[]) => void;
}) {
  const t = useTranslations('OwnerTasks');
  const locale = useLocale();
  const headingId = useId();
  const setPending = usePanelPending();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [viewing, setViewing] = useState<AttachmentView | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const root = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const queue = useRef(Promise.resolve());
  const inFlight = useRef(0);

  const reason = useCallback((code: string) => {
    const values = {
      image: MAX_IMAGE_INPUT_BYTES / MiB, pdf: MAX_PDF_BYTES / MiB, count: MAX_ATTACHMENTS_PER_TASK, cap: BUSINESS_ATTACHMENT_BYTES / MiB,
    };
    return t.has(`errors.${code}`) ? t(`errors.${code}`, values) : t('errors.service_unavailable');
  }, [t]);

  const update = useCallback((key: string, patch: Partial<Upload>) =>
    setUploads((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item))), []);

  const send = useCallback((key: string, file: File, name: string) => new Promise<void>((resolve) => {
    const form = new FormData();
    form.append('file', file, name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/owner/tasks/${taskId}/attachments`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) update(key, { progress: event.loaded / event.total }); };
    update(key, { progress: 0 });
    const fail = (code: string) => {
      update(key, { progress: null, error: reason(code) });
      setAnnouncement(t('attachments.failed', { name, reason: reason(code) }));
    };
    xhr.onload = () => {
      const body = xhr.response as { attachment?: AttachmentView; error?: unknown } | null;
      if (xhr.status === 201 && body?.attachment) {
        const created = body.attachment;
        onFiles((list) => [...list.filter((item) => item.id !== created.id), created]);
        exitShell(root.current?.querySelector(`[data-upload-id="${CSS.escape(key)}"]`) ?? null);
        setUploads((list) => list.filter((item) => item.key !== key));
        setAnnouncement(t('attachments.attached', { name: created.name }));
      } else fail(typeof body?.error === 'string' ? body.error : 'service_unavailable');
      resolve();
    };
    xhr.onerror = () => { fail('network'); resolve(); };
    xhr.send(form);
  }), [onFiles, reason, t, taskId, update]);

  const attach = useCallback((picked: File[], pasted: boolean) => {
    if (readOnly || picked.length === 0) return;
    setProblem(null);
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date());
    const unnamed = picked.filter((file) => pasted && (file.name === '' || GENERIC.test(file.name)));
    for (const file of picked) {
      const key = crypto.randomUUID();
      const nth = unnamed.indexOf(file);
      const name = nth === -1 ? file.name : t('attachments.pastedName', { time }) + (unnamed.length > 1 ? ` (${nth + 1})` : '');
      const refused = precheck(file);
      setUploads((list) => [...list, { key, name, progress: null, error: refused && reason(refused) }]);
      if (refused) {
        setAnnouncement(t('attachments.failed', { name, reason: reason(refused) }));
        continue;
      }
      inFlight.current += 1;
      setPending(true);
      // One at a time, in the order given, so the task's cap is met in that order.
      queue.current = queue.current.then(() => send(key, file, name)).then(() => {
        inFlight.current -= 1;
        if (inFlight.current === 0) setPending(false);
      });
    }
  }, [locale, readOnly, reason, send, setPending, t]);

  // A paste anywhere while the peek is open: the panel is modal, so the page
  // behind it cannot be the target. Only a paste carrying files is taken; text
  // pastes as it always has.
  useEffect(() => {
    if (readOnly) return;
    const onPaste = (event: ClipboardEvent) => {
      const pasted = filesOf(event.clipboardData);
      if (pasted.length === 0) return;
      event.preventDefault();
      attach(pasted, true);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [attach, readOnly]);

  // A drop anywhere on the peek. Only a drag carrying files counts.
  useEffect(() => {
    const dialog = root.current?.closest('dialog');
    if (readOnly || !dialog) return;
    const carries = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const over = (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      setDragging(true);
    };
    const leave = (event: DragEvent) => { if (event.relatedTarget === null || !dialog.contains(event.relatedTarget as Node)) setDragging(false); };
    const drop = (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      setDragging(false);
      attach(filesOf(event.dataTransfer), false);
    };
    dialog.addEventListener('dragover', over);
    dialog.addEventListener('dragleave', leave);
    dialog.addEventListener('drop', drop);
    return () => {
      dialog.removeEventListener('dragover', over);
      dialog.removeEventListener('dragleave', leave);
      dialog.removeEventListener('drop', drop);
    };
  }, [attach, readOnly]);

  useEffect(() => { if (viewing) viewer.current?.showModal(); }, [viewing]);

  async function remove(file: AttachmentView) {
    setProblem(null);
    let code: string | null = null;
    try {
      const response = await fetch(`/api/owner/tasks/attachments/${file.id}`, { method: 'DELETE' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: unknown };
        code = typeof body.error === 'string' ? body.error : 'service_unavailable';
      }
    } catch {
      code = 'network';
    }
    if (code) {
      setProblem(t('attachments.removeRefused', { name: file.name, reason: reason(code) }));
      return;
    }
    exitShell(root.current?.querySelector(`[data-file-id="${CSS.escape(file.id)}"]`) ?? null);
    onFiles((list) => list.filter((other) => other.id !== file.id));
    setAnnouncement(t('attachments.removed', { name: file.name }));
    addButton.current?.focus();
  }

  const size = (bytes: number) => new Intl.NumberFormat(locale, {
    style: 'unit', unit: bytes < MiB ? 'kilobyte' : 'megabyte', maximumFractionDigits: 1,
  }).format(bytes < MiB ? bytes / 1024 : bytes / MiB);
  const images = files.filter((file) => file.kind === 'image');
  const pdfs = files.filter((file) => file.kind === 'pdf');
  const removeClass = 'inline-flex size-8 shrink-0 touch-manipulation items-center justify-center rounded-md text-zinc-600 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-zinc-400 dark:hover:text-zinc-50';

  return (
    <section
      ref={root}
      aria-labelledby={headingId}
      className={`mt-6 rounded-md ${dragging ? 'outline-2 outline-offset-4 outline-dashed outline-accent' : ''}`}
    >
      <div className="flex items-center justify-between gap-4">
        <h3 id={headingId} className="text-sm font-medium">{t('attachments.heading')}</h3>
        {!readOnly && (
          <button ref={addButton} type="button" onClick={() => picker.current?.click()} className={`${secondaryButtonClass} inline-flex items-center gap-2`}>
            <Paperclip size={16} {...icon} />
            {t('attachments.add')}
          </button>
        )}
      </div>
      {!readOnly && (
        <>
          <input
            ref={picker}
            type="file"
            multiple
            // `image/*` opens the photo library and camera on phones, which hand over JPEG.
            accept="image/*,application/pdf"
            hidden
            onChange={(event) => {
              attach([...(event.currentTarget.files ?? [])], false);
              event.currentTarget.value = '';
            }}
          />
          <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">
            {dragging ? t('attachments.dropHere') : t('attachments.hint')}
          </p>
        </>
      )}

      {images.length > 0 && (
        <ul className="mt-3 grid grid-cols-4 gap-2">
          {images.map((file) => (
            <li key={file.id} data-file-id={file.id} className={`${styles.enter} relative`}>
              <button
                type="button"
                onClick={() => setViewing(file)}
                className="block aspect-square w-full overflow-hidden rounded-md border border-zinc-300 bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:border-zinc-700 dark:bg-zinc-900"
              >
                {/* Authenticated, no-store media must bypass Next's shared image cache. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={file.url} alt={t('attachments.open', { name: file.name })} loading="lazy" className="size-full object-cover" />
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => void remove(file)}
                  className="absolute top-1 right-1 inline-flex size-7 touch-manipulation items-center justify-center rounded-md border border-zinc-300 bg-zinc-50 text-zinc-700 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
                >
                  <X size={14} {...icon} />
                  <span className="sr-only">{t('attachments.remove', { name: file.name })}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {pdfs.length > 0 && (
        <ul className="mt-3 space-y-2">
          {pdfs.map((file) => (
            <li key={file.id} data-file-id={file.id} className={`${styles.enter} flex items-center gap-1 rounded-md border border-zinc-300 pr-1 dark:border-zinc-700`}>
              <a
                href={file.url}
                download={file.name}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <FilePdf size={18} {...icon} className="shrink-0 text-zinc-600 dark:text-zinc-400" />
                <span className="truncate">{file.name}</span>
                <span className="ml-auto shrink-0 font-mono text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{size(file.byteSize)}</span>
                <span className="sr-only">{t('attachments.download')}</span>
              </a>
              {!readOnly && (
                <button type="button" onClick={() => void remove(file)} className={removeClass}>
                  <X size={16} {...icon} />
                  <span className="sr-only">{t('attachments.remove', { name: file.name })}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {uploads.length > 0 && (
        <ul className="mt-3 space-y-2">
          {uploads.map((item) => (
            <li key={item.key} data-upload-id={item.key} className={`${styles.enter} text-sm`}>
              {item.error ? (
                <div className="flex items-start gap-2">
                  <WarningCircle size={18} {...icon} className="mt-0.5 shrink-0 text-red-700 dark:text-red-300" />
                  <p className="min-w-0 flex-1 leading-6 text-red-700 dark:text-red-300">
                    <span className="font-medium [overflow-wrap:anywhere]">{item.name}</span> {item.error}
                  </p>
                  <button type="button" onClick={(event) => { exitShell(event.currentTarget.closest('li')); setUploads((list) => list.filter((other) => other.key !== item.key)); }} className={removeClass}>
                    <X size={16} {...icon} />
                    <span className="sr-only">{t('attachments.dismiss', { name: item.name })}</span>
                  </button>
                </div>
              ) : (
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate">{item.name}</span>
                    <span className={`${styles.loading} shrink-0 font-mono text-xs text-zinc-600 tabular-nums dark:text-zinc-400`}>
                      {item.progress === null ? t('attachments.waiting')
                        : item.progress < 1 ? t('attachments.uploading', { percent: Math.round(item.progress * 100) })
                        : t('attachments.processing')}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={item.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round((item.progress ?? 0) * 100)}
                    className={`${styles.loading} mt-1 h-1 overflow-hidden rounded-full bg-zinc-300 dark:bg-zinc-700`}
                  >
                    <div className="h-full bg-accent" style={{ width: `${Math.round((item.progress ?? 0) * 100)}%` }} />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && <p role="alert" className="mt-3 text-sm leading-6 text-red-700 dark:text-red-300">{problem}</p>}
      <p aria-live="polite" className="sr-only">{announcement}</p>

      <dialog
        ref={viewer}
        aria-label={viewing?.name}
        onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); }}
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); setViewing(null); event.currentTarget.close(); }}
        onClick={(event) => { if (event.target === event.currentTarget) { setViewing(null); event.currentTarget.close(); } }}
        className={`${styles.dialog} m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-4xl rounded-xl border border-zinc-300 bg-zinc-50 p-0 text-zinc-950 backdrop:bg-zinc-950/70 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50`}
      >
        {viewing && (
          <figure className="flex max-h-[90dvh] flex-col">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <figcaption className="truncate text-sm font-medium">{viewing.name}</figcaption>
              <button type="button" onClick={() => { setViewing(null); viewer.current?.close(); }} className={removeClass}>
                <X size={18} {...icon} />
                <span className="sr-only">{t('attachments.close')}</span>
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={viewing.url} alt={viewing.name} className="min-h-0 flex-1 object-contain" />
          </figure>
        )}
      </dialog>
    </section>
  );
}
