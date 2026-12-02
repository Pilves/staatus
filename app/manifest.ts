import type { MetadataRoute } from 'next';
import { getTranslations } from 'next-intl/server';
import { themeColors } from '@/lib/theme/colors';

/**
 * The installed app. `/` sends each person to their own workspace,
 * so one start URL fits every role. The manifest takes one colour per field;
 * the dark variant reaches the browser through the viewport's media-scoped
 * theme-color in app/layout.tsx.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations('HomePage');
  return {
    name: t('title'),
    short_name: t('title'),
    description: t('description'),
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // Lets an open tab ask whether this app is already installed (lib/pwa/install.ts).
    related_applications: [{ platform: 'webapp', url: '/manifest.webmanifest' }],
    theme_color: themeColors.light,
    background_color: themeColors.light,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
