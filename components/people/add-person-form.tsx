'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Panel, usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass } from '../kit/form-kit';
import { birthDateProblem, MIN_WORKING_AGE } from '@/lib/people/input';

type Option = { id: string; name: string };
/** Lower-cased, for the duplicate warning. */
type Known = { name: string; email: string | null };
type Added = Known & { id: string; label: string; roles: string; invite: 'none' | 'sending' | 'sent' | 'failed' | 'self' };
type AddError = 'noRole' | 'noLocation' | 'invalidRequest' | 'unauthorized' | 'forbidden'
  | 'unknownLocation' | 'unknownRole' | 'unavailable' | 'selfAlreadyLinked';
/** The signed-in owner's own email while they have no employee record here. */
type Self = { email: string } | null;

const blank = { firstName: '', lastName: '', email: '', dateOfBirth: '' };
const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

async function post(url: string, body: unknown) {
  try {
    const response = await fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    return { status: response.ok ? 200 : response.status, result };
  } catch {
    return { status: 0, result: null };
  }
}

function errorOf(status: number, code: unknown): AddError {
  if (code === 'unknown_location') return 'unknownLocation';
  if (code === 'unknown_role') return 'unknownRole';
  if (code === 'already_linked') return 'selfAlreadyLinked';
  return status === 400 ? 'invalidRequest' : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'unavailable';
}

/**
 * "Add person": a panel at `?add=1` that stays open
 * after each save so five people are five short forms, not five page loads.
 * Roles and locations stay ticked between people; the text fields clear.
 *
 * Create and invite are the two existing POSTs, in that order, so a failed
 * invitation leaves a person who exists and a "Send again" that only re-sends —
 * never a second create.
 *
 * "This is me" (`self`) links the new person to the owner's own account on
 * create, so there is nobody to invite; the server enforces it (`createEmployee`).
 */
export function AddPersonPanelClient({ roles, locations, roster, self }: { roles: Option[]; locations: Option[]; roster: Known[]; self: Self }) {
  const t = useTranslations('OwnerEmployees');
  const formId = useId();
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState(false);

  return (
    <Panel
      title={t('addTitle')}
      trigger={t('add')}
      triggerClassName={buttonClass}
      param="add"
      footer={roles.length > 0 && (
        <button type="submit" form={formId} disabled={pending} aria-busy={pending} className={buttonClass}>
          {t(pending ? 'saving' : inviting ? 'addAndInvite' : 'addOne')}
        </button>
      )}
    >
      <AddPersonForm pending={pending} id={formId} roles={roles} locations={locations} roster={roster} self={self} onEmail={setInviting} onPending={setPending} />
    </Panel>
  );
}

function AddPersonForm({ id, roles, locations, roster, self, pending, onEmail, onPending }: {
  id: string; roles: Option[]; locations: Option[]; roster: Known[]; self: Self; pending: boolean;
  onEmail: (present: boolean) => void; onPending: (pending: boolean) => void;
}) {
  const t = useTranslations('OwnerEmployees');
  const router = useRouter();
  const { confirmDiscard } = usePanel();
  const preset = useSearchParams().get('role');
  const [text, setText] = useState(blank);
  const [minor, setMinor] = useState(false);
  const [school, setSchool] = useState(false);
  const [me, setMe] = useState(false);
  // Once used (or refused), the option is gone until the page is reloaded.
  const [selfUsed, setSelfUsed] = useState(false);
  // Roles and locations intentionally carry over between completed people.
  usePanelDirty(Object.values(text).some(Boolean) || minor || school);
  const [roleIds, setRoleIds] = useState<string[]>(() => (
    roles.length === 1 ? [roles[0].id] : roles.filter((role) => role.id === preset).map((role) => role.id)
  ));
  const [locationIds, setLocationIds] = useState<string[]>(() => (locations.length === 1 ? [locations[0].id] : []));
  const [error, setError] = useState<AddError | null>(null);
  const [birthError, setBirthError] = useState<ReturnType<typeof birthDateProblem>>(null);
  // The viewer's own calendar date, which is what the date field shows.
  const today = new Date().toLocaleDateString('sv-SE');
  const [added, setAdded] = useState<Added[]>([]);
  const busy = useRef(false);
  const setCreatePending = usePanelPending();
  const setInvitationsPending = usePanelPending();
  const invitations = useRef(new Set<string>());
  const first = useRef<HTMLInputElement>(null);
  const focusAfterCreate = useRef(false);
  useEffect(() => {
    if (!pending && focusAfterCreate.current) {
      focusAfterCreate.current = false;
      first.current?.focus();
    }
  }, [pending]);
  // Focus lands on First name rather than the panel's ✕, which comes first in the DOM.
  useEffect(() => first.current?.focus(), []);

  if (roles.length === 0) {
    return (
      <p className="text-base leading-7">
        {t('noRolesYet')} <Link href="/owner/employees/roles?add=role" className={linkClass}>{t('addRole')}</Link>
      </p>
    );
  }

  function chooseMe(checked: boolean) {
    setMe(checked);
    setText((current) => ({ ...current, email: checked && self ? self.email : '' }));
    onEmail(false);
    setError(null);
  }

  function edit(key: keyof typeof blank, value: string) {
    setText((current) => ({ ...current, [key]: value }));
    if (key === 'email') onEmail(value.trim() !== '');
    if (key === 'dateOfBirth') setBirthError(null);
    setError(null);
  }

  function toggle(list: string[], set: (next: string[]) => void, value: string, checked: boolean) {
    set(checked ? [...list, value] : list.filter((item) => item !== value));
    setError(null);
  }

  const known = [...roster, ...added];
  const fullName = `${text.firstName.trim()} ${text.lastName.trim()}`.toLowerCase();
  const email = text.email.trim().toLowerCase();
  const sameName = !!text.firstName.trim() && !!text.lastName.trim() && known.some((person) => person.name === fullName);
  const sameEmail = !!email && known.some((person) => person.email === email);

  async function invite(employeeId: string) {
    const mark = (invite: Added['invite']) => setAdded((current) => current.map((person) => (
      person.id === employeeId ? { ...person, invite } : person
    )));
    if (invitations.current.has(employeeId)) return;
    invitations.current.add(employeeId);
    setInvitationsPending(true);
    mark('sending');
    try {
      const { status } = await post(`/api/owner/employees/${employeeId}/invitation`, {});
      mark(status === 200 ? 'sent' : 'failed');
    } finally {
      invitations.current.delete(employeeId);
      setInvitationsPending(invitations.current.size > 0);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    if (roleIds.length === 0) return setError('noRole');
    if (locationIds.length === 0 && locations.length > 0) return setError('noLocation');
    const birthProblem = minor && text.dateOfBirth ? birthDateProblem(text.dateOfBirth, today) : null;
    setBirthError(birthProblem);
    if (birthProblem) return;
    busy.current = true;
    setCreatePending(true);
    onPending(true);
    setError(null);
    const { status, result } = await post('/api/owner/employees', {
      ...(me && { self: true }),
      firstName: text.firstName, lastName: text.lastName, email: text.email.trim() || null,
      phone: null,
      isMinor: minor, compulsoryEducation: minor && school, dateOfBirth: (minor && text.dateOfBirth) || null,
      minWeeklyHours: null, maxWeeklyHours: null, locationIds, roleIds,
    });
    busy.current = false;
    setCreatePending(false);
    onPending(false);
    const record = result?.employee as { id?: unknown } | undefined;
    if (status !== 200 || typeof record?.id !== 'string') {
      const failure = errorOf(status, result?.error);
      if (failure === 'selfAlreadyLinked') {
        chooseMe(false);
        setSelfUsed(true);
      }
      return setError(failure);
    }

    const person: Added = {
      id: record.id,
      label: t('fullName', { firstName: text.firstName.trim(), lastName: text.lastName.trim() }),
      name: fullName,
      email: email || null,
      roles: roles.filter((role) => roleIds.includes(role.id)).map((role) => role.name).join(', '),
      invite: me ? 'self' : email ? 'sending' : 'none',
    };
    setAdded((current) => [...current, person]);
    setText(blank);
    setMinor(false);
    setSchool(false);
    onEmail(false);
    focusAfterCreate.current = true;
    if (me) {
      setMe(false);
      setSelfUsed(true);
    } else if (email) await invite(person.id);
    router.refresh();
  }

  const who = text.firstName.trim() || t('thisPerson');

  return (
    <form id={id} onSubmit={submit} className="space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <fieldset disabled={pending} className="min-w-0 space-y-6">
        {self && !selfUsed && (
          <div className="space-y-1">
            <label className={checkboxLabelClass}>
              <input type="checkbox" checked={me} className={checkboxClass} aria-describedby={`${id}-me-help`}
                onChange={(event) => chooseMe(event.target.checked)} />
              {t('thisIsMe')}
            </label>
            <p id={`${id}-me-help`} className={`${helpClass} [overflow-wrap:anywhere]`}>{t('thisIsMeHelp', { email: self.email })}</p>
          </div>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${id}-first`} className={labelClass}>{t('firstName')}</label>
            <input ref={first} id={`${id}-first`} required maxLength={100} autoComplete="off" value={text.firstName}
              onChange={(event) => edit('firstName', event.target.value)} className={fieldClass} />
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-last`} className={labelClass}>{t('lastName')}</label>
            <input id={`${id}-last`} required maxLength={100} autoComplete="off" value={text.lastName}
              aria-describedby={sameName ? `${id}-same-name` : undefined}
              onChange={(event) => edit('lastName', event.target.value)} className={fieldClass} />
          </div>
          {sameName && <p id={`${id}-same-name`} className={`${helpClass} sm:col-span-2`}>{t('sameName', { name: `${text.firstName.trim()} ${text.lastName.trim()}` })}</p>}
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-email`} className={labelClass}>{t('email')}</label>
          <input id={`${id}-email`} type="email" maxLength={320} autoComplete="off" value={text.email} readOnly={me}
            aria-describedby={sameEmail ? `${id}-same-email` : undefined}
            onChange={(event) => edit('email', event.target.value)} className={fieldClass} />
          {sameEmail && <p id={`${id}-same-email`} className={helpClass}>{t('sameEmail')}</p>}
        </div>
        {roles.length > 1 && (
          <fieldset className="space-y-1">
            <legend className="mb-2 text-sm font-medium">{t('roles')}</legend>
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
            <legend className="mb-2 text-sm font-medium">{t('locations')}</legend>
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
            <input type="checkbox" checked={minor} className={checkboxClass}
              onChange={(event) => { setMinor(event.target.checked); setError(null); }} />
            {t('under18')}
          </label>
          {/* Under 18 is the one field with an unsafe default (§3.9a), so it is
              asked here; everything else about a person waits for their page. */}
          {minor && (
            <div className="space-y-4 border-l-2 border-zinc-200 pl-4 dark:border-zinc-700">
              <div className="space-y-2">
                <label htmlFor={`${id}-dob`} className={labelClass}>{t('dateOfBirth')}</label>
                <input id={`${id}-dob`} type="date" value={text.dateOfBirth} max={today}
                  aria-describedby={birthError ? `${id}-dob-error ${id}-dob-help` : `${id}-dob-help`} aria-invalid={birthError !== null || undefined}
                  onChange={(event) => edit('dateOfBirth', event.target.value)} className={fieldClass} />
                {birthError && <p id={`${id}-dob-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(birthError, { age: MIN_WORKING_AGE })}</p>}
                <p id={`${id}-dob-help`} className={helpClass}>{t('dateOfBirthHelp')}</p>
              </div>
              <label className={checkboxLabelClass}>
                <input type="checkbox" checked={school} className={checkboxClass}
                  onChange={(event) => setSchool(event.target.checked)} />
                {t('compulsoryEducation')}
              </label>
            </div>
          )}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">
          {t(error, { name: who })}
        </p>
      )}
      {added.length > 0 && (
        <section aria-labelledby={`${id}-added`} className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
          <h3 id={`${id}-added`} className="text-sm font-medium">{t('addedTitle')}</h3>
          <ul className="mt-1">
            {added.map((person) => (
              <li key={person.id} className="flex flex-wrap items-center gap-x-2 text-sm leading-6">
                <span className="[overflow-wrap:anywhere]">
                  {[person.label, person.roles, t(`added_${person.invite}`)].filter(Boolean).join(' · ')}
                </span>
                {person.invite === 'failed' && (
                  <button type="button" onClick={() => void invite(person.id)} className={linkClass}>{t('inviteAgain')}</button>
                )}
                <Link href={`/owner/employees/${person.id}`} className={linkClass}
                  onNavigate={(event) => { if (!confirmDiscard(() => router.push(`/owner/employees/${person.id}`))) event.preventDefault(); }}>{t('open')}</Link>
              </li>
            ))}
          </ul>
          <p role="status" className="sr-only">{t('addedAnnounce', { name: added[added.length - 1].label })}</p>
        </section>
      )}
    </form>
  );
}
