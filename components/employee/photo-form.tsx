'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const PHOTO_SIZE = 256;

/** Keep the original photo in the browser; upload only the visible circular crop. */
export function PhotoForm({ initialPhotoUrl }: { initialPhotoUrl: string | null }) {
  const t = useTranslations('EmployeePhoto');
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const decodeVersion = useRef(0);
  const [source, setSource] = useState<ImageBitmap | null>(null);
  const [photoUrl, setPhotoUrl] = useState(initialPhotoUrl);
  const [zoom, setZoom] = useState(100);
  const [horizontal, setHorizontal] = useState(50);
  const [vertical, setVertical] = useState(50);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'tooLarge' | 'unsupported' | 'invalidImage' | 'unavailable' | null>(null);
  const [notice, setNotice] = useState<'saved' | 'removed' | null>(null);

  useEffect(() => () => { decodeVersion.current += 1; }, []);
  useEffect(() => () => source?.close(), [source]);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!source || !context) return;
    const side = Math.min(source.width, source.height) * 100 / zoom;
    context.clearRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
    context.save();
    context.beginPath();
    context.arc(PHOTO_SIZE / 2, PHOTO_SIZE / 2, PHOTO_SIZE / 2, 0, Math.PI * 2);
    context.clip();
    context.drawImage(source, (source.width - side) * horizontal / 100, (source.height - side) * vertical / 100,
      side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    context.restore();
  }, [source, zoom, horizontal, vertical]);

  function clearSource() {
    setSource(null);
    if (input.current) input.current.value = '';
  }

  async function choose(file: File | undefined) {
    setError(null);
    setNotice(null);
    if (!file) return;
    setSource(null);
    if (file.size > MAX_SOURCE_BYTES) { setError('tooLarge'); return; }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('unsupported'); return; }
    setPending(true);
    const version = ++decodeVersion.current;
    try {
      const bitmap = await createImageBitmap(file);
      if (version !== decodeVersion.current) { bitmap.close(); return; }
      if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) {
        bitmap.close();
        setError('invalidImage');
        return;
      }
      setZoom(100);
      setHorizontal(50);
      setVertical(50);
      setSource(bitmap);
    } catch { setError('invalidImage'); }
    finally { setPending(false); }
  }

  async function save(remove = false) {
    if (pending) return;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      let body: FormData | undefined;
      if (!remove) {
        const preview = canvas.current;
        if (!source || !preview) throw new Error('missing_crop');
        const blob = await new Promise<Blob | null>(resolve => preview.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('missing_crop');
        body = new FormData();
        body.append('photo', blob, 'profile.png');
      }
      const response = await fetch('/api/employee/me/photo', { method: remove ? 'DELETE' : 'POST', body });
      if (!response.ok) throw new Error('photo_unavailable');
      const result: { photoUrl: string | null } = await response.json();
      setPhotoUrl(result.photoUrl);
      clearSource();
      setNotice(remove ? 'removed' : 'saved');
      router.refresh();
    } catch { setError('unavailable'); }
    finally { setPending(false); }
  }

  const slider = (key: 'zoom' | 'horizontal' | 'vertical', value: number, set: (next: number) => void) => (
    <div className="space-y-2">
      <label htmlFor={`${id}-${key}`} className={labelClass}>{t(key)}</label>
      <input id={`${id}-${key}`} type="range" min={key === 'zoom' ? 100 : 0} max={key === 'zoom' ? 300 : 100}
        step={1} value={value} disabled={pending} onChange={event => set(Number(event.target.value))}
        aria-valuetext={`${value}%`} className="min-h-11 w-full accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
    </div>
  );

  return (
    <section aria-labelledby={`${id}-title`} aria-busy={pending} className="space-y-5">
      <h3 id={`${id}-title`} className="text-base font-medium">{t('title')}</h3>
      <p id={`${id}-help`} className={helpClass}>{t('help')}</p>
      {source ? (
        <canvas ref={canvas} width={PHOTO_SIZE} height={PHOTO_SIZE} role="img" aria-label={t('preview')}
          className="size-48 max-w-full rounded-full bg-zinc-100 ring-1 ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-700" />
      ) : photoUrl ? (
        // Authenticated, no-store media must bypass Next's shared image cache.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photoUrl} alt={t('photo')} width={128} height={128} className="size-32 rounded-full object-cover" />
      ) : <p className={helpClass}>{t('empty')}</p>}
      <div className="space-y-2">
        <label htmlFor={`${id}-file`} className={labelClass}>{t('choose')}</label>
        <input ref={input} id={`${id}-file`} type="file" accept="image/jpeg,image/png,image/webp" disabled={pending}
          aria-describedby={`${id}-help`} className={fieldClass} onChange={event => void choose(event.target.files?.[0])} />
      </div>
      {source && <div className="max-w-sm space-y-3">
        <p className={helpClass}>{t('cropHelp')}</p>
        {slider('zoom', zoom, setZoom)}
        {slider('horizontal', horizontal, setHorizontal)}
        {slider('vertical', vertical, setVertical)}
      </div>}
      {error && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(error)}</p>}
      <p role="status" className={helpClass}>{pending ? t('working') : notice ? t(notice) : ''}</p>
      <div className="flex flex-wrap gap-3">
        {source && <>
          <button type="button" disabled={pending} aria-busy={pending} className={buttonClass} onClick={() => void save()}>{t('save')}</button>
          <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => { clearSource(); setError(null); }}>{t('cancel')}</button>
        </>}
        {photoUrl && <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => void save(true)}>{t('remove')}</button>}
      </div>
    </section>
  );
}
