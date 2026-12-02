/**
 * Default props for every Phosphor icon in the product (AGENTS.md: Phosphor
 * only, `strokeWidth={1.5}` globally).
 *
 * A plain module, not `IconContext`: the provider is a client component and
 * would not reach the `/dist/ssr` icons the server components render.
 *
 * `aria-hidden` is part of the default because no icon here carries meaning on
 * its own — §4.3 requires a text label beside every status indicator, so the
 * icon is always decorative to a screen reader.
 */
export const icon = { strokeWidth: 1.5, 'aria-hidden': true } as const;
