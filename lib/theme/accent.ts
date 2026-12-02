/**
 * Accessible tenant accent derivation.
 *
 * A single tenant-chosen hex accent cannot simultaneously satisfy WCAG AA
 * (4.5:1) against both zinc-50 (light theme) and the charcoal dark surfaces
 * (`DARK_PAGE` up to `DARK_SURFACE`). Given one source, we derive two theme variants that do:
 *
 *   - `light.accent`: the source, or darkened toward zinc-950 just far enough
 *     to reach AA against zinc-50.
 *   - `dark.accent`: the source, or lightened toward zinc-50 just far enough
 *     to reach AA against the lightest dark surface (`DARK_SURFACE`), so it
 *     also passes on the page and on cards.
 *
 * For each theme we also return the readable foreground (`on`) to place on
 * accent-filled controls. We pick zinc-50 or zinc-950 by higher measured
 * contrast against the derived accent — the derivation guarantees that at
 * least one of them clears AA.
 *
 * The `source` field is preserved verbatim (only normalized to uppercase
 * `#RRGGBB`) so admin UI can still show the tenant's chosen color.
 *
 * Pure module: no I/O, no globals, no randomness.
 */

import { themeColors } from './colors';

/** Standard Tailwind zinc-50 (light theme background / dark theme ink). */
export const ZINC_50 = '#FAFAFA';
/** Standard Tailwind zinc-950 (light theme ink; the darker label on accent fills). */
export const ZINC_950 = '#09090B';
/** The dark theme's page background, the zinc-950 that app/globals.css remaps to charcoal. */
export const DARK_PAGE: string = themeColors.dark;

/**
 * The lightest surface `text-accent` sits on in the dark theme: zinc-800, the raised
 * surface of the charcoal ramp in app/globals.css. Clearing AA here clears it on the
 * page and on cards too, which are darker.
 */
export const DARK_SURFACE = '#404246';

/** WCAG AA minimum contrast for normal-size text and UI controls. */
export const AA_CONTRAST = 4.5;

/**
 * Numerical safety margin above 4.5. Reaching *exactly* 4.5 is fine per WCAG,
 * but iterative derivation converges asymptotically; we stop as soon as we
 * clear this small margin so rounding to 8-bit sRGB cannot land us below 4.5.
 */
const AA_MARGIN = 0.01;

export type Rgb = readonly [number, number, number];

type ThemeVariant = {
  /** Derived hex accent for this theme; may equal the source if it already passes. */
  accent: string;
  /** Foreground ink to use on `bg-accent` fills in this theme. */
  on: string;
  /** Measured contrast(accent, lightest background of the theme). ≥ 4.5 by construction. */
  contrast: number;
  /** True when the derivation had to shift the source toward the opposite ink. */
  derived: boolean;
};

export type AccentPalette = {
  /** Preserved source, normalized to uppercase `#RRGGBB`. */
  source: string;
  light: ThemeVariant;
  dark: ThemeVariant;
};

type AccentErrorCode =
  | 'not-a-string'
  | 'missing-hash'
  | 'bad-length'
  | 'bad-characters';

export type AccentResult =
  | { ok: true; palette: AccentPalette }
  | { ok: false; error: AccentErrorCode };

// --- parsing ---------------------------------------------------------------

const HEX3 = /^#[0-9a-fA-F]{3}$/;
const HEX6 = /^#[0-9a-fA-F]{6}$/;

/**
 * Parse `#rgb` or `#rrggbb` (case-insensitive) to sRGB triples [0,255]. Returns
 * a discriminated result rather than throwing so callers (admin save,
 * middleware) can render field-level feedback without a try/catch.
 */
export type ParseResult =
  | { ok: true; rgb: Rgb; normalized: string }
  | { ok: false; error: AccentErrorCode };

export function parseHex(input: unknown): ParseResult {
  if (typeof input !== 'string') return { ok: false, error: 'not-a-string' };
  if (!input.startsWith('#')) return { ok: false, error: 'missing-hash' };
  if (input.length !== 4 && input.length !== 7) return { ok: false, error: 'bad-length' };
  if (input.length === 4 && !HEX3.test(input)) return { ok: false, error: 'bad-characters' };
  if (input.length === 7 && !HEX6.test(input)) return { ok: false, error: 'bad-characters' };

  const expanded =
    input.length === 4
      ? `#${input[1]}${input[1]}${input[2]}${input[2]}${input[3]}${input[3]}`
      : input;

  const r = Number.parseInt(expanded.slice(1, 3), 16);
  const g = Number.parseInt(expanded.slice(3, 5), 16);
  const b = Number.parseInt(expanded.slice(5, 7), 16);
  return { ok: true, rgb: [r, g, b] as const, normalized: expanded.toUpperCase() };
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

// --- WCAG math -------------------------------------------------------------

/**
 * WCAG 2.x relative luminance. Channels normalized to [0,1], gamma-expanded to
 * linear sRGB, then weighted with the standard coefficients.
 * https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
 */
export function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio. Order-independent. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// --- derivation ------------------------------------------------------------

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Binary-search the minimum mix ratio `t` in [0,1] from `source` toward
 * `opposite` such that contrast(mix, background) meets AA + margin.
 *
 * Rounds to 8-bit sRGB at every probe so the returned hex is exactly what
 * a caller renders and its contrast holds after rounding.
 *
 * Assumes passing is monotonic in t: once a mix toward `opposite` clears the
 * target, every later mix does too. Light: bg=zinc-50, opp=zinc-950. Dark:
 * bg=the lightest charcoal surface, opp=zinc-50; nothing darker than that
 * surface reaches 4.5:1 against it, so only mixes lighter than the surface
 * pass, and those only gain contrast as t grows.
 */
function deriveVariant(source: Rgb, background: Rgb, opposite: Rgb): { accent: Rgb; contrast: number; derived: boolean } {
  const target = AA_CONTRAST + AA_MARGIN;
  const rounded = (rgb: Rgb): Rgb => [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];

  const startRatio = contrastRatio(rounded(source), background);
  if (startRatio >= target) return { accent: rounded(source), contrast: startRatio, derived: false };

  let lo = 0;
  let hi = 1;
  // 24 bisections halve the interval to ~6e-8 — well below one 8-bit step.
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(rounded(mix(source, opposite, mid)), background) >= target) hi = mid;
    else lo = mid;
  }
  const accent = rounded(mix(source, opposite, hi));
  return { accent, contrast: contrastRatio(accent, background), derived: true };
}

// --- public API ------------------------------------------------------------

/**
 * Derive the accessible accent palette. Never throws for user input; returns a
 * discriminated result. Purely mathematical — no side effects.
 */
export function deriveAccent(input: unknown): AccentResult {
  const parsed = parseHex(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const source = parsed.rgb;
  const zinc50 = parseHex(ZINC_50);
  const zinc950 = parseHex(ZINC_950);
  const darkSurface = parseHex(DARK_SURFACE);
  // Constants above are well-formed; assert to narrow the type.
  if (!zinc50.ok || !zinc950.ok || !darkSurface.ok) throw new Error('accent: zinc constants unparseable');

  const lightRaw = deriveVariant(source, zinc50.rgb, zinc950.rgb);
  const darkRaw = deriveVariant(source, darkSurface.rgb, zinc50.rgb);

  const pickOn = (accent: Rgb): { on: string; onRgb: Rgb } => {
    const cLight = contrastRatio(accent, zinc50.rgb);
    const cDark = contrastRatio(accent, zinc950.rgb);
    return cLight >= cDark
      ? { on: ZINC_50, onRgb: zinc50.rgb }
      : { on: ZINC_950, onRgb: zinc950.rgb };
  };

  const lightOn = pickOn(lightRaw.accent);
  const darkOn = pickOn(darkRaw.accent);

  // Invariant: the picked foreground clears AA against the derived accent.
  // Guaranteed by construction of `deriveVariant` (contrast to the theme's
  // background ≥ target; light's background is zinc-50, and the dark surface is
  // lighter than zinc-950, so a dark accent clears zinc-950 by more), but
  // asserted so a future edit to the derivation cannot silently regress.
  const lightOnContrast = contrastRatio(lightRaw.accent, lightOn.onRgb);
  const darkOnContrast = contrastRatio(darkRaw.accent, darkOn.onRgb);
  if (lightOnContrast < AA_CONTRAST || darkOnContrast < AA_CONTRAST) {
    throw new Error(
      `accent: readable foreground failed AA (light=${lightOnContrast}, dark=${darkOnContrast})`,
    );
  }

  return {
    ok: true,
    palette: {
      source: parsed.normalized,
      light: {
        accent: toHex(lightRaw.accent),
        on: lightOn.on,
        contrast: lightRaw.contrast,
        derived: lightRaw.derived,
      },
      dark: {
        accent: toHex(darkRaw.accent),
        on: darkOn.on,
        contrast: darkRaw.contrast,
        derived: darkRaw.derived,
      },
    },
  };
}

/**
 * Application-wide neutral accent used when a tenant has no `accent_color` set.
 * Matches the `--accent` default in `app/globals.css`; the pair here is the
 * single source of truth for the fallback palette rendered by the tenant layout.
 */
export const NEUTRAL_ACCENT_SOURCE = '#71717A';

/**
 * The neutral fallback palette. Derived once at module load — pure, no I/O.
 * A construction failure here would indicate a bug in `deriveAccent`, not user
 * input, so we assert rather than degrade silently.
 */
export const NEUTRAL_ACCENT_PALETTE: AccentPalette = (() => {
  const result = deriveAccent(NEUTRAL_ACCENT_SOURCE);
  if (!result.ok) throw new Error(`accent: neutral fallback failed to derive (${result.error})`);
  return result.palette;
})();

/**
 * The admin host's palette. The neutral grey above reads as disabled on a
 * primary button, and admin has no tenant colour to replace it, so its buttons
 * are ink-on-paper: zinc-900 in light, Tailwind's zinc-200 in dark. `disabled:opacity-60`
 * then lands visibly lighter (light) or darker (dark) than the enabled fill.
 */
export const ADMIN_ACCENT_PALETTE: AccentPalette = (() => {
  const light = deriveAccent('#18181B');
  const dark = deriveAccent('#E4E4E7');
  if (!light.ok || !dark.ok) throw new Error('accent: admin palette failed to derive');
  return { source: light.palette.source, light: light.palette.light, dark: dark.palette.dark };
})();

/**
 * Emit CSS declarations that override `--accent` and `--on-accent` per active
 * theme. Values are already normalized `#RRGGBB` from `deriveAccent`, so no
 * additional escaping is needed to embed them safely in a `<style>` element.
 */
export function accentCssVariables(palette: AccentPalette): string {
  return (
    `:root{--accent:${palette.light.accent};--on-accent:${palette.light.on};}` +
    `@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--accent:${palette.dark.accent};--on-accent:${palette.dark.on};}}` +
    `:root[data-theme=dark]{--accent:${palette.dark.accent};--on-accent:${palette.dark.on};}`
  );
}
