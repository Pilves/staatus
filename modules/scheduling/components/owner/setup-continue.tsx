import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { buttonClass } from '@/components/kit/form-styles';
import type { OwnerSetup } from '@/modules/scheduling/server/setup';
import { setupComplete } from './setup-flow';

/**
 * The way back to the setup checklist from a page it sends the owner to:
 * progress, the next step by name and Continue setup. Nothing once setup is
 * complete, because `/owner` then hands over to the Overview.
 */
export async function SetupContinue({ setup, className = '' }: { setup: OwnerSetup; className?: string }) {
  if (setupComplete(setup)) return null;
  const t = await getTranslations('OwnerSetup');
  const settings = await getTranslations('Settings');
  const counts = [setup.locations, setup.roles, setup.schedulableEmployees, setup.staffingTargets, setup.periods];
  const nextStep = ['locations', 'roles', 'people', 'staffing', 'period'][counts.findIndex((count) => count === 0)];
  return (
    <aside aria-label={settings('onboardingTitle')} className={`rounded-lg border border-zinc-300 p-5 dark:border-zinc-700 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{settings('onboardingTitle')}</h2>
          <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('progress', { done: counts.filter((count) => count > 0).length, total: counts.length })}</p>
        </div>
        <Link href={`/owner#setup-${nextStep}`} className={buttonClass}>{settings('continueSetup')}</Link>
      </div>
      {nextStep && <p className="mt-3 text-sm">{settings('nextStep', { step: t(`${nextStep}.title`) })}</p>}
    </aside>
  );
}
