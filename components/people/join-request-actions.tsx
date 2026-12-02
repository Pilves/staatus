'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Menu } from '@/components/kit/menu';
import { Panel, usePanel, usePanelPending } from '@/components/kit/panel';
import { buttonClass, checkboxClass, checkboxLabelClass, secondaryButtonClass, useFormSubmit } from '../kit/form-kit';

type Option = { id: string; name: string };
type Request = { id: string; name: string; email: string };
type ApproveProblem = 'noRole' | 'noLocation' | 'emailTaken' | 'unknownLocation' | 'unknownRole' | 'notFound'
  | 'invalidRequest' | 'unauthorized' | 'forbidden' | 'unavailable';

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const codes: Record<string, ApproveProblem> = {
  email_taken: 'emailTaken', unknown_location: 'unknownLocation', unknown_role: 'unknownRole', not_found: 'notFound',
};

/**
 * A waiting row's actions (ADR 0060): Approve opens a panel that
 * places the person, and ⋯ holds Decline behind a confirm naming them.
 */
export function JoinRequestActions({ request, roles, locations }: { request: Request; roles: Option[]; locations: Option[] }) {
  const t = useTranslations('JoinLink');
  const formId = useId();
  const [pending, setPending] = useState(false);
  const { error, feedback, sendDelete } = useFormSubmit();
  return (
    <>
      <Panel
        title={t('approveTitle', { name: request.name })}
        trigger={t('approve')}
        triggerClassName={secondaryButtonClass}
        footer={roles.length > 0 && (
          <button type="submit" form={formId} disabled={pending} aria-busy={pending} className={buttonClass}>
            {t(pending ? 'working' : 'approveSubmit')}
          </button>
        )}
      >
        <ApproveForm id={formId} request={request} roles={roles} locations={locations} onPending={setPending} />
      </Panel>
      <Menu label={t('requestActions', { name: request.name })} items={[{
        label: t('decline'),
        danger: { question: t('declineQuestion', { name: request.name }), confirm: t('decline') },
        onSelect: () => void sendDelete(`/api/owner/join-requests/${encodeURIComponent(request.id)}`),
      }]} />
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="basis-full pb-2 text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
    </>
  );
}

function ApproveForm({ id, request, roles, locations, onPending }: {
  id: string; request: Request; roles: Option[]; locations: Option[]; onPending: (pending: boolean) => void;
}) {
  const t = useTranslations('JoinLink');
  const people = useTranslations('OwnerEmployees');
  const router = useRouter();
  const { close } = usePanel();
  const setPanelPending = usePanelPending();
  // One role or location is the only answer, so it is chosen already, as Add person does.
  const [roleIds, setRoleIds] = useState<string[]>(() => (roles.length === 1 ? [roles[0].id] : []));
  const [locationIds, setLocationIds] = useState<string[]>(() => (locations.length === 1 ? [locations[0].id] : []));
  const [minor, setMinor] = useState(false);
  const [school, setSchool] = useState(false);
  const [problem, setProblem] = useState<ApproveProblem | null>(null);
  const [pending, setPending] = useState(false);

  if (roles.length === 0) {
    return (
      <p className="text-base leading-7">
        {people('noRolesYet')} <Link href="/owner/employees/roles?add=role" className={linkClass}>{people('addRole')}</Link>
      </p>
    );
  }

  function toggle(list: string[], set: (next: string[]) => void, value: string, checked: boolean) {
    set(checked ? [...list, value] : list.filter((item) => item !== value));
    setProblem(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (roleIds.length === 0) return setProblem('noRole');
    if (locationIds.length === 0) return setProblem('noLocation');
    setPending(true);
    onPending(true);
    setPanelPending(true);
    setProblem(null);
    try {
      const response = await fetch(`/api/owner/join-requests/${encodeURIComponent(request.id)}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locationIds, roleIds, isMinor: minor, compulsoryEducation: minor && school }),
      });
      const result = await response.json().catch(() => null) as { error?: unknown } | null;
      if (response.ok) {
        setPanelPending(false);
        close();
        router.refresh();
        return;
      }
      const code = typeof result?.error === 'string' ? codes[result.error] : undefined;
      setProblem(code ?? (response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
        : response.status === 400 ? 'invalidRequest' : 'unavailable'));
    } catch {
      setProblem('unavailable');
    } finally {
      setPending(false);
      onPending(false);
      setPanelPending(false);
    }
  }

  return (
    <form id={id} onSubmit={submit} className="space-y-6">
      <noscript><p className="text-sm leading-6">{people('javascriptRequired')}</p></noscript>
      <p className="max-w-prose text-base leading-7 [overflow-wrap:anywhere]">{t('approveIntro', { name: request.name, email: request.email })}</p>
      <fieldset disabled={pending} className="min-w-0 space-y-6">
        {roles.length > 1 && (
          <fieldset className="space-y-1">
            <legend className="mb-2 text-sm font-medium">{people('roles')}</legend>
            <div className="flex flex-wrap gap-x-6">
              {roles.map((role) => (
                <label key={role.id} className={checkboxLabelClass}>
                  <input type="checkbox" checked={roleIds.includes(role.id)} className={checkboxClass}
                    onChange={(event) => toggle(roleIds, setRoleIds, role.id, event.target.checked)} />
                  <span className="[overflow-wrap:anywhere]">{role.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {locations.length > 1 && (
          <fieldset className="space-y-1">
            <legend className="mb-2 text-sm font-medium">{people('locations')}</legend>
            <div className="flex flex-wrap gap-x-6">
              {locations.map((location) => (
                <label key={location.id} className={checkboxLabelClass}>
                  <input type="checkbox" checked={locationIds.includes(location.id)} className={checkboxClass}
                    onChange={(event) => toggle(locationIds, setLocationIds, location.id, event.target.checked)} />
                  <span className="[overflow-wrap:anywhere]">{location.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="space-y-2">
          <label className={checkboxLabelClass}>
            <input type="checkbox" checked={minor} className={checkboxClass} onChange={(event) => setMinor(event.target.checked)} />
            {people('under18')}
          </label>
          {minor && (
            <div className="border-l border-zinc-300 pl-4 dark:border-zinc-700">
              <label className={checkboxLabelClass}>
                <input type="checkbox" checked={school} className={checkboxClass} onChange={(event) => setSchool(event.target.checked)} />
                {people('compulsoryEducation')}
              </label>
            </div>
          )}
        </div>
      </fieldset>
      {problem && (
        <p role="alert" className="text-sm leading-6 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">
          {problem === 'noRole' || problem === 'noLocation'
            ? people(problem, { name: request.name })
            : problem === 'emailTaken' ? t('emailTaken', { email: request.email }) : t(problem)}
        </p>
      )}
    </form>
  );
}
