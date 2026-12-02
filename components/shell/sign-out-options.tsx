'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { SignOut } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { buttonClass, checkboxClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { clearSnapshots } from '@/lib/pwa/snapshot';
import { pushSubscription } from './account-actions';

export function SignOutOptions({ copy }: {
  copy: { apps: string; confirm: string; confirmApps: string; cancel: string; failed: string; expired: string; forbidden: string; login: string; pending: string };
}) {
  const [disconnectApps, setDisconnectApps] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<'failed' | 'expired' | 'forbidden' | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setFailure(null);
    setPending(true);
    const response = await fetch('/api/auth/logout-everywhere', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: disconnectApps ? 'browsers-and-apps' : 'browsers' }),
    }).catch(() => null);
    if (!response?.ok) {
      setPending(false);
      if (response?.status === 401) {
        clearSnapshots();
        setFailure('expired');
      } else if (response?.status === 403) {
        setFailure('forbidden');
      } else {
        setFailure('failed');
      }
      return;
    }
    clearSnapshots();
    if (disconnectApps) {
      const subscription = await pushSubscription();
      await subscription?.unsubscribe().catch(() => false);
    }
    // A full navigation discards the signed-in client router cache.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign('/login');
  }

  const signIn = failure === 'expired' || failure === 'forbidden';
  return <form onSubmit={submit} aria-busy={pending} className="space-y-6">
    <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-6">
      <input type="checkbox" name="apps" checked={disconnectApps} onChange={event => setDisconnectApps(event.target.checked)} disabled={pending} className={`mt-1 ${checkboxClass}`} />
      {copy.apps}
    </label>
    {failure && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{copy[failure]}</p>}
    <div className="flex flex-wrap gap-3">
      <button type="submit" disabled={pending || signIn} className={`${buttonClass} inline-flex items-center justify-center gap-2 bg-red-700! text-white!`}>
        <SignOut size={18} {...icon} />{pending ? copy.pending : disconnectApps ? copy.confirmApps : copy.confirm}
      </button>
      <Link href={signIn ? '/login' : '/'} className={`${secondaryButtonClass} inline-flex items-center justify-center`}>{signIn ? copy.login : copy.cancel}</Link>
    </div>
  </form>;
}
