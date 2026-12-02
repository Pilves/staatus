'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, fieldClass, labelClass, selectClass } from '@/components/kit/form-styles';
import { Panel, usePanelPending } from '@/components/kit/panel';
import { DelayedLabel } from './delayed-label';

type Place = { id: string; name: string };

/**
 * New project (§3d.7): a name and where it belongs, a location or the whole
 * business (`id` ''). The server names the default sections in the creator's
 * language; the new project opens straight away.
 */
export function NewProject({ places }: { places: Place[] }) {
  const t = useTranslations('OwnerTasks');
  const formId = useId();
  const [busy, setBusy] = useState(false);
  return (
    <Panel
      title={t('newProject')}
      param="new"
      trigger={<><Plus size={18} {...icon} />{t('newProject')}</>}
      triggerClassName="inline-flex min-h-11 touch-manipulation items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px"
      footer={<>
        <p role="status" className="sr-only">{busy ? t('creatingProject') : ''}</p>
        <button type="submit" form={formId} disabled={busy} aria-busy={busy} className={buttonClass}>
          {busy ? <DelayedLabel normal={t('createProject')} pending={t('creatingProject')} /> : t('createProject')}
        </button>
      </>}
    >
      <NewProjectForm id={formId} places={places} busy={busy} setBusy={setBusy} />
    </Panel>
  );
}

function NewProjectForm({ id, places, busy, setBusy }: { id: string; places: Place[]; busy: boolean; setBusy: (busy: boolean) => void }) {
  const t = useTranslations('OwnerTasks');
  const router = useRouter();
  const setPending = usePanelPending();
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    if (!name) { setError(t('projectNameNeeded')); return; }
    const place = String(data.get('place') ?? '');
    submitting.current = true;
    setError(null);
    setBusy(true);
    setPending(true);
    try {
      const response = await fetch('/api/owner/tasks/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, locationId: place || null }),
      });
      const body = await response.json().catch(() => ({})) as { project?: { id: string }; error?: string };
      if (!response.ok || !body.project) {
        const code = body.error ?? 'service_unavailable';
        setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.service_unavailable'));
        return;
      }
      router.push(`/owner/tasks/${body.project.id}`);
    } catch {
      setError(t('errors.network'));
    } finally {
      submitting.current = false;
      setBusy(false);
      setPending(false);
    }
  }

  return (
    <form id={id} onSubmit={submit} aria-busy={busy || undefined} className="space-y-6">
      <div className="space-y-2">
        <label htmlFor={`${id}-name`} className={labelClass}>{t('projectName')}</label>
        <input id={`${id}-name`} name="name" required maxLength={120} autoFocus className={fieldClass} placeholder={t('projectNamePlaceholder')} />
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-place`} className={labelClass}>{t('projectPlace')}</label>
        <select id={`${id}-place`} name="place" defaultValue={places[0]?.id} className={selectClass}>
          {places.map((place) => <option key={place.id || 'business'} value={place.id}>{place.name}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{error}</p>}
    </form>
  );
}
