'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CaretDown, CaretRight, DeviceMobile } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { promptInstall, useInstallState } from '@/lib/pwa/install';

/**
 * Install Olek on this device: Chromium's own prompt where it is on
 * offer, otherwise the steps this browser needs, or that it cannot. Gone once
 * installed, and inside the installed app. A settings row, like the ones on Me.
 */
export function InstallApp() {
  const t = useTranslations('InstallApp');
  const state = useInstallState();
  const [steps, setSteps] = useState(false);
  if (state === 'none') return null;
  const prompt = state === 'prompt';
  return (
    <>
      <button type="button" aria-expanded={prompt ? undefined : steps}
        className="flex min-h-16 w-full touch-manipulation items-center gap-4 rounded-md px-1 text-left transition-colors duration-150 [-webkit-tap-highlight-color:transparent] outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent active:bg-zinc-200 dark:active:bg-zinc-800"
        onClick={() => (prompt ? void promptInstall() : setSteps((open) => !open))}>
        <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent"><DeviceMobile size={22} {...icon} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-medium">{t('button')}</span>
          <span className="block text-sm leading-5 text-zinc-600 dark:text-zinc-400">{t('description')}</span>
        </span>
        {prompt
          ? <CaretRight size={16} {...icon} className="shrink-0 text-zinc-600 dark:text-zinc-400" />
          : <CaretDown size={16} {...icon} className={`shrink-0 text-zinc-600 transition-transform duration-150 dark:text-zinc-400 ${steps ? 'rotate-180' : ''}`} />}
      </button>
      {!prompt && steps && <p className="px-1 pb-3 pl-[3.75rem] text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(state)}</p>}
    </>
  );
}
