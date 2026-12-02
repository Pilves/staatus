import { describe, expect, it } from 'vitest';
import {
  AA_CONTRAST,
  ADMIN_ACCENT_PALETTE,
  DARK_PAGE,
  DARK_SURFACE,
  NEUTRAL_ACCENT_PALETTE,
  NEUTRAL_ACCENT_SOURCE,
  ZINC_50,
  ZINC_950,
  accentCssVariables,
  contrastRatio,
  deriveAccent,
  parseHex,
  relativeLuminance,
} from '../lib/theme/accent';

// A hex helper: reparse via the module to keep this file honest.
function rgb(h: string) {
  const p = parseHex(h);
  if (!p.ok) throw new Error(`bad test hex: ${h}`);
  return p.rgb;
}

const Z50 = rgb(ZINC_50);
const DARK = rgb(DARK_SURFACE);
const PAGE = rgb(DARK_PAGE);

function contrasts(accentHex: string) {
  const a = rgb(accentHex);
  return { light: contrastRatio(a, Z50), dark: contrastRatio(a, DARK) };
}

describe('deriveAccent — dark variant on every dark surface', () => {
  it('the neutral default clears AA on the raised surface and so on the page', () => {
    const { accent } = NEUTRAL_ACCENT_PALETTE.dark;
    expect(contrastRatio(rgb(accent), DARK)).toBeGreaterThanOrEqual(AA_CONTRAST);
    expect(contrastRatio(rgb(accent), PAGE)).toBeGreaterThanOrEqual(AA_CONTRAST);
  });
});

describe('deriveAccent — invariants across representative accents', () => {
  const cases: Array<{ label: string; source: string }> = [
    { label: 'neutral mid gray', source: '#71717A' }, // current default accent
    { label: 'lighter neutral gray', source: '#A0A0A0' },
    { label: 'near-black', source: '#050505' },
    { label: 'near-white', source: '#F5F5F5' },
    { label: 'saturated blue', source: '#0066FF' }, // brand-recognizable
    { label: 'warm terracotta', source: '#E07856' },
    { label: 'saturated red', source: '#FF0033' },
    { label: 'high-chroma yellow', source: '#FFDD00' },
    { label: 'deep green', source: '#004422' },
    { label: 'shorthand hex', source: '#f80' }, // must expand to #FF8800
  ];

  for (const { label, source } of cases) {
    it(`${label} (${source}) produces AA-passing derived pair`, () => {
      const res = deriveAccent(source);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const { light, dark } = res.palette;

      // Derived accents pass AA against their theme background.
      expect(contrasts(light.accent).light).toBeGreaterThanOrEqual(AA_CONTRAST);
      expect(contrasts(dark.accent).dark).toBeGreaterThanOrEqual(AA_CONTRAST);

      // Reported contrast matches an independent recomputation from the hex.
      expect(light.contrast).toBeCloseTo(contrasts(light.accent).light, 4);
      expect(dark.contrast).toBeCloseTo(contrasts(dark.accent).dark, 4);

      // Foreground ink is one of the two neutrals and passes AA on the fill.
      expect([ZINC_50, ZINC_950]).toContain(light.on);
      expect([ZINC_50, ZINC_950]).toContain(dark.on);
      expect(contrastRatio(rgb(light.accent), rgb(light.on))).toBeGreaterThanOrEqual(AA_CONTRAST);
      expect(contrastRatio(rgb(dark.accent), rgb(dark.on))).toBeGreaterThanOrEqual(AA_CONTRAST);
    });
  }
});

describe('deriveAccent — source preservation and derivation flag', () => {
  it('normalizes to uppercase #RRGGBB but preserves the color', () => {
    const res = deriveAccent('#f80');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.palette.source).toBe('#FF8800');
  });

  it('keeps the source as-is when it already passes AA vs the theme background', () => {
    // Near-black source: light theme keeps it, dark theme must brighten it.
    const res = deriveAccent('#050505');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.palette.light.derived).toBe(false);
    expect(res.palette.light.accent).toBe('#050505');
    expect(res.palette.dark.derived).toBe(true);
    expect(res.palette.dark.accent).not.toBe('#050505');
  });

  it('mirror case: near-white source is kept for dark, darkened for light', () => {
    const res = deriveAccent('#F5F5F5');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.palette.dark.derived).toBe(false);
    expect(res.palette.dark.accent).toBe('#F5F5F5');
    expect(res.palette.light.derived).toBe(true);
  });

  it('picks the higher-contrast ink for on-accent labels', () => {
    // A light source in dark theme is kept bright → zinc-950 label must win.
    const bright = deriveAccent('#F5F5F5');
    expect(bright.ok).toBe(true);
    if (!bright.ok) return;
    expect(bright.palette.dark.on).toBe(ZINC_950);

    // A dark source in light theme is kept dark → zinc-50 label must win.
    const dark = deriveAccent('#050505');
    expect(dark.ok).toBe(true);
    if (!dark.ok) return;
    expect(dark.palette.light.on).toBe(ZINC_50);
  });
});

describe('deriveAccent — malformed input', () => {
  const bad: Array<[unknown, string]> = [
    [null, 'not-a-string'],
    [undefined, 'not-a-string'],
    [123456, 'not-a-string'],
    ['abcdef', 'missing-hash'], // no leading #
    ['#abcd', 'bad-length'], // 4 hex digits
    ['#abcdefg', 'bad-length'], // 7 hex digits
    ['#GGGGGG', 'bad-characters'],
    ['#12345Z', 'bad-characters'],
    ['#ab-', 'bad-characters'],
    ['', 'missing-hash'],
    ['#', 'bad-length'],
  ];

  for (const [input, code] of bad) {
    it(`rejects ${JSON.stringify(input)} with ${code}`, () => {
      const res = deriveAccent(input);
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error).toBe(code);
    });
  }
});

describe('WCAG math', () => {
  it('relative luminance for pure black, white and mid-gray', () => {
    expect(relativeLuminance(rgb('#000000'))).toBeCloseTo(0, 6);
    expect(relativeLuminance(rgb('#FFFFFF'))).toBeCloseTo(1, 6);
    //  has L ≈ 0.2159 in sRGB gamma space.
    expect(relativeLuminance(rgb('#808080'))).toBeCloseTo(0.2159, 3);
  });

  it('contrast is symmetric and matches WCAG reference values', () => {
    // black on white = 21:1 exactly per WCAG.
    expect(contrastRatio(rgb('#000000'), rgb('#FFFFFF'))).toBeCloseTo(21, 3);
    expect(contrastRatio(rgb('#FFFFFF'), rgb('#000000'))).toBeCloseTo(21, 3);
  });
});

describe('deriveAccent — rounding at the AA boundary', () => {
  it('every produced hex survives an 8-bit round-trip without falling below AA', () => {
    // Sweep grays from near-boundary values in both directions to catch a
    // rounding step that would drop from ≥4.5 to <4.5 after parsing back.
    for (let v = 40; v <= 210; v += 1) {
      const h = `#${v.toString(16).padStart(2, '0').repeat(3).toUpperCase()}`;
      const res = deriveAccent(h);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const l = contrasts(res.palette.light.accent).light;
      const d = contrasts(res.palette.dark.accent).dark;
      expect(l).toBeGreaterThanOrEqual(AA_CONTRAST);
      expect(d).toBeGreaterThanOrEqual(AA_CONTRAST);
    }
  });

  it('derivation is idempotent — feeding a derived accent back keeps it', () => {
    const first = deriveAccent('#FFDD00');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const again = deriveAccent(first.palette.light.accent);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.palette.light.accent).toBe(first.palette.light.accent);
    expect(again.palette.light.derived).toBe(false);
  });
});

describe('neutral fallback and CSS variable emission', () => {
  it('exports a neutral palette derived from the platform accent source', () => {
    const result = deriveAccent(NEUTRAL_ACCENT_SOURCE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(NEUTRAL_ACCENT_PALETTE).toEqual(result.palette);
    expect(NEUTRAL_ACCENT_PALETTE.source).toBe('#71717A');
  });

  it('emits `--accent` and `--on-accent` for both themes, with the picked foregrounds', () => {
    const css = accentCssVariables(NEUTRAL_ACCENT_PALETTE);
    expect(css).toContain(`--accent:${NEUTRAL_ACCENT_PALETTE.light.accent}`);
    expect(css).toContain(`--on-accent:${NEUTRAL_ACCENT_PALETTE.light.on}`);
    expect(css).toContain('@media (prefers-color-scheme:dark)');
    expect(css).toContain(`--accent:${NEUTRAL_ACCENT_PALETTE.dark.accent}`);
    expect(css).toContain(`--on-accent:${NEUTRAL_ACCENT_PALETTE.dark.on}`);
    // No <, >, quote injection possible: values are `#RRGGBB` from `deriveAccent`.
    expect(css).not.toMatch(/[<>"']/);
  });

  it('applied to a saturated blue emits the derived light/dark pair, not the source', () => {
    const derived = deriveAccent('#0070F3');
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    const css = accentCssVariables(derived.palette);
    expect(css).toContain(derived.palette.light.accent);
    expect(css).toContain(derived.palette.dark.accent);
    expect(css).toContain(derived.palette.light.on);
    expect(css).toContain(derived.palette.dark.on);
  });
});

describe('admin palette', () => {
  const rgb = (hex: string) => { const parsed = parseHex(hex); if (!parsed.ok) throw new Error(hex); return parsed.rgb; };
  // A primary button at `disabled:opacity-60` over the page background.
  const disabled = (accent: string, page: string) => rgb(accent).map((value, i) => Math.round(value * 0.4 + rgb(page)[i] * 0.6)) as unknown as readonly [number, number, number];

  it('fills primary buttons far from the neutral grey that reads as disabled', () => {
    for (const [theme, page] of [['light', ZINC_50], ['dark', DARK_PAGE]] as const) {
      const { accent, on } = ADMIN_ACCENT_PALETTE[theme];
      expect(contrastRatio(rgb(accent), rgb(on))).toBeGreaterThanOrEqual(AA_CONTRAST);
      // 10.7 on the charcoal dark page; even zinc-50 reaches only 13 there.
      expect(contrastRatio(rgb(accent), rgb(page))).toBeGreaterThan(10);
      // Enabled and disabled fills are clearly apart in both themes.
      expect(contrastRatio(rgb(accent), disabled(accent, page))).toBeGreaterThan(2);
    }
  });
});
