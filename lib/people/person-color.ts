import type { CSSProperties } from 'react';

/**
 * The fixed palette an owner picks a person's colour from. Each hex
 * has a relative luminance of 0.17–0.22, which keeps it at 3:1 or more against
 * the light surfaces (white, zinc-200, emerald-50). The charcoal dark theme
 * is too light for that band, so `dark` is the same colour mixed
 * 30% toward white, at 3:1 or more against the dark surfaces (zinc-950,
 * zinc-900, zinc-800, emerald-950, indigo-950, red-950). It only ever draws a
 * stripe; text keeps its colour.
 *
 * `google` is the Calendar API event `colorId` nearest each one: Google has
 * eleven fixed event colours and accepts nothing else.
 */
export const PERSON_COLORS = {
  red: { hex: '#E02019', dark: '#E9635E', google: '11' },
  orange: { hex: '#D15A0B', dark: '#DF8C54', google: '6' },
  yellow: { hex: '#A37B04', dark: '#BFA34F', google: '5' },
  green: { hex: '#368D19', dark: '#72AF5E', google: '10' },
  mint: { hex: '#108D63', dark: '#58AF92', google: '2' },
  cyan: { hex: '#0985AF', dark: '#53AAC7', google: '7' },
  blue: { hex: '#3E69EA', dark: '#7896F0', google: '9' },
  lavender: { hex: '#7764D8', dark: '#A092E4', google: '1' },
  purple: { hex: '#AF3BD5', dark: '#C776E2', google: '3' },
  pink: { hex: '#DF2271', dark: '#E9649C', google: '4' },
  grey: { hex: '#797979', dark: '#A1A1A1', google: '8' },
} as const;

export type PersonColor = keyof typeof PERSON_COLORS;
export const personColors = Object.keys(PERSON_COLORS) as PersonColor[];

export const isPersonColor = (value: unknown): value is PersonColor =>
  typeof value === 'string' && Object.hasOwn(PERSON_COLORS, value);

/** Null for a person without a colour: their events keep whatever colour Google has. */
export const googleColorId = (color: string | null | undefined): string | null =>
  isPersonColor(color) ? PERSON_COLORS[color].google : null;

/**
 * The left stripe on a shift. A border rather than an inset shadow, so it adds
 * its width instead of sliding under the text of a tightly padded chip.
 * `light-dark` follows the root `color-scheme` the theme sets; a browser
 * without it drops that declaration and keeps the light hex. Undefined leaves
 * the shift exactly as it looked before colours.
 */
export const personStripe = (color: string | null | undefined): CSSProperties | undefined => {
  if (!isPersonColor(color)) return undefined;
  const { hex, dark } = PERSON_COLORS[color];
  return { borderLeft: `4px solid ${hex}`, borderLeftColor: `light-dark(${hex}, ${dark})` };
};
