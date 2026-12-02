import type { MetadataRoute } from 'next';
import { localeAlternates, publicPaths } from '@/lib/site';

// The same image serves dev and production; resolve the root at request time.
export const dynamic = 'force-dynamic';

// Only the apex has public pages, each in Estonian and under `/en` in English;
// every entry names both, so a crawler pairs them.
export default function sitemap(): MetadataRoute.Sitemap {
  return publicPaths.flatMap((path) => (['et', 'en'] as const).map((locale) => {
    const { canonical, languages } = localeAlternates(path, locale);
    return { url: canonical, alternates: { languages } };
  }));
}
