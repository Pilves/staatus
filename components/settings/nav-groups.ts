import { getTranslations } from 'next-intl/server';

/**
 * The Settings sections as one flat list, ordered by how often an owner needs
 * them, each with an icon so every entry reads as a link (owner, 2026-10-27).
 * The setup page and Billing, which shares its frame, list the same ones; the
 * owner's own display comes last, set apart, since it changes nothing for the business.
 */
export async function settingsNavGroups() {
  const settings = await getTranslations('Settings');
  const billing = await getTranslations('Billing');
  const item = (value: string, glyph: string) => ({ value, glyph, label: settings(`${value}.title`) });
  return [{
    label: '',
    items: [
      item('business', 'business'), item('brand', 'brand'), item('locations', 'locations'), item('schedule', 'schedule'),
      item('pay', 'pay'), { value: 'billing', glyph: 'billing', label: billing('title'), href: '/owner/billing' },
      item('integrations', 'integrations'),
      { ...item('display', 'display'), separate: true, note: settings('display.note') },
    ],
  }];
}
