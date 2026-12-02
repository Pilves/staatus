import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { Moon, Sun } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';

const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

export async function readTheme(): Promise<Theme> {
  const value = (await cookies()).get('theme')?.value;
  return value === 'light' || value === 'dark' ? value : 'system';
}

export async function setTheme(formData: FormData) {
  'use server';
  const requested = formData.get('theme');
  const store = await cookies();
  if (requested === 'light' || requested === 'dark') {
    store.set('theme', requested, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
  } else store.delete('theme');
  // The root layout paints <html data-theme>, so every route re-renders.
  revalidatePath('/', 'layout');
}

// A 64×40 preview of each appearance: a page with a heading bar and a text
// line, painted in the colours that choice would give. "Same as device" is
// split down the middle, since it may be either.
const swatch = {
  light: ['bg-zinc-50', 'bg-zinc-50'],
  dark: ['bg-zinc-900', 'bg-zinc-900'],
  system: ['bg-zinc-50', 'bg-zinc-900'],
} as const;

function Swatch({ theme }: { theme: Theme }) {
  const [left, right] = swatch[theme];
  const lines = (dark: boolean) => (
    <span className="flex flex-1 flex-col gap-1 p-1.5">
      <span className={`h-1.5 w-2/3 rounded-full ${dark ? 'bg-zinc-50' : 'bg-zinc-950'}`} />
      <span className={`h-1 w-full rounded-full ${dark ? 'bg-zinc-600' : 'bg-zinc-300'}`} />
    </span>
  );
  return (
    <span aria-hidden className="flex h-10 w-16 overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
      <span className={`flex flex-1 ${left}`}>{lines(theme === 'dark')}</span>
      {theme === 'system' && <span className={`flex flex-1 ${right}`}>{lines(true)}</span>}
    </span>
  );
}

/**
 * Appearance control on Me. Same shape as the locale switcher: a server action
 * writes a `theme` cookie the root layout reads, so no client component and no
 * user column. The choice is per device, like the system setting it overrides.
 */
export async function ThemeSwitcher() {
  const current = await readTheme();
  const t = await getTranslations('ThemeSwitcher');

  return (
    <form action={setTheme} aria-labelledby="appearance" className="mt-2 grid max-w-md grid-cols-3 gap-3">
      {themes.map((theme) => {
        const active = theme === current;
        return (
          <button
            key={theme}
            type="submit"
            name="theme"
            value={theme}
            aria-pressed={active}
            className={`flex min-h-11 touch-manipulation flex-col items-center gap-2 rounded-lg border p-3 text-sm transition-colors duration-150 [-webkit-tap-highlight-color:transparent] outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent active:bg-zinc-200 dark:active:bg-zinc-800 ${active ? 'border-accent font-medium ring-1 ring-accent' : 'border-zinc-300 text-zinc-600 hover:border-zinc-500 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-zinc-500'}`}
          >
            <Swatch theme={theme} />
            {t(theme)}
          </button>
        );
      })}
    </form>
  );
}

/**
 * One-tap light/dark toggle for page headers. Both buttons render and the
 * `dark:` variant shows the one that switches away from what is on screen, so
 * it is right under "Match device" too without knowing the device setting.
 */
export async function ThemeToggle() {
  const t = await getTranslations('ThemeSwitcher');
  const button = 'min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md outline-offset-2 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px dark:hover:bg-zinc-800';

  return (
    <form action={setTheme}>
      <button type="submit" name="theme" value="dark" aria-label={t('toDark')} title={t('toDark')} className={`inline-flex dark:hidden ${button}`}>
        <Moon size={22} {...icon} />
      </button>
      <button type="submit" name="theme" value="light" aria-label={t('toLight')} title={t('toLight')} className={`hidden dark:inline-flex ${button}`}>
        <Sun size={22} {...icon} />
      </button>
    </form>
  );
}
