import { getTranslations } from 'next-intl/server';
import { Info } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { HideTips } from './hide-tips';

/**
 * One first-run tip: a sentence in the page flow, never an overlay, with the
 * one "Hide tips" that turns every tip off (docs/design/onboarding-2026-09.md
 * §2). It does not animate: present at first paint, gone on the next render.
 * No card, border or fill; the icon and the button set it apart from page copy.
 */
export async function Hint({ text, className = '' }: { text: string; className?: string }) {
  const t = await getTranslations('Onboarding');
  return (
    <aside aria-label={t('tipLabel')} className={`flex flex-wrap items-start justify-end gap-x-4 text-sm leading-6 text-zinc-700 dark:text-zinc-300 ${className}`}>
      <p className="flex min-w-0 flex-[1_1_100%] gap-2 sm:flex-[1_1_0%]">
        <Info size={16} {...icon} className="mt-1 shrink-0" />
        <span className="min-w-0 max-w-prose">{text}</span>
      </p>
      <HideTips label={t('hideTips')} />
    </aside>
  );
}
