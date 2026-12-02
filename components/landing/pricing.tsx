import { getTranslations } from 'next-intl/server';
import { listedModuleIds } from '@/lib/modules/catalog';

export async function Pricing({ muted }: { muted: string }) {
  const t = await getTranslations('Billing');
  return <ul className="grid gap-5 md:grid-cols-2">
    {listedModuleIds.map(id => <li key={id} className="space-y-3 rounded-lg border border-zinc-300 p-6 dark:border-zinc-700">
      <h3 className="text-xl font-medium tracking-tight">{t(id)}</h3>
      <p className={`text-base leading-7 ${muted}`}>{t(`${id}Description`)}</p>
    </li>)}
  </ul>;
}
