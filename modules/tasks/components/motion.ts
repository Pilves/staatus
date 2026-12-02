// Motion for the project page (`docs/DESIGN_RULES.md` §3): quiet, on the
// operational curves, and checked against reduced motion here, because the
// global reset in `app/globals.css` reaches CSS animations but not WAAPI.

export const reducedMotion = () => typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function tokenMilliseconds(value: string, fallback = 150) {
  const token = value.trim(), amount = parseFloat(token);
  if (!Number.isFinite(amount) || amount <= 0) return fallback;
  return token.endsWith('ms') ? amount : token.endsWith('s') ? amount * 1000 : fallback;
}

export type Rects = Map<string, DOMRect>;

/** Where every task card or row under `root` is now, by task id, for a FLIP after the next render. */
export function capture(root: HTMLElement | null): Rects {
  const rects: Rects = new Map();
  root?.querySelectorAll<HTMLElement>('[data-task-id]').forEach((el) => rects.set(el.dataset.taskId!, el.getBoundingClientRect()));
  return rects;
}

function slide(el: HTMLElement, from: DOMRect, duration: number, easing: string, delay = 0, fade = false) {
  const to = el.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (!dx && !dy && !fade) return;
  el.animate(
    [{ transform: `translate(${dx}px, ${dy}px)`, ...(fade ? { opacity: 0 } : {}) }, { transform: 'none', ...(fade ? { opacity: 1 } : {}) }],
    { duration, easing, delay, fill: 'backwards' },
  );
}

/**
 * Plays the layout change since `before`; a dropped card settles from the
 * pointer position. A moved card is found by id after its column remounts.
 */
export function play(root: HTMLElement | null, before: Rects, settle?: { id: string; from: DOMRect }) {
  if (!root) return;
  const reduced = reducedMotion();
  const tokens = getComputedStyle(document.documentElement);
  const duration = tokenMilliseconds(tokens.getPropertyValue('--motion-enter-duration'));
  const easing = tokens.getPropertyValue('--motion-enter-ease').trim();
  root.querySelectorAll<HTMLElement>('[data-task-id]').forEach((el) => {
    const id = el.dataset.taskId!;
    const from = settle?.id === id ? settle.from : before.get(id);
    if (!from) return;
    if (reduced) {
      const to = el.getBoundingClientRect();
      if (from.left !== to.left || from.top !== to.top) el.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration, easing });
    } else slide(el, from, duration, easing);
  });
}

/** New tasks enter immediately; reduced motion uses opacity only. */
export function flyIn(root: HTMLElement | null, flights: { id: string; from: DOMRect }[]) {
  if (!root) return;
  const tokens = getComputedStyle(document.documentElement);
  const duration = tokenMilliseconds(tokens.getPropertyValue('--motion-enter-duration'));
  const easing = tokens.getPropertyValue('--motion-enter-ease').trim();
  flights.forEach(({ id, from }) => {
    const el = root.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (reducedMotion()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing });
    else slide(el, from, duration, easing, 0, true);
  });
}

/** Leave only an inert, content-free surface while the original is removed. */
export function exitShell(el: Element | null) {
  if (!(el instanceof HTMLElement)) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const tokens = getComputedStyle(document.documentElement);
  const shell = document.createElement('div');
  shell.setAttribute('aria-hidden', 'true');
  Object.assign(shell.style, {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`,
    width: `${rect.width}px`, height: `${rect.height}px`, pointerEvents: 'none',
    zIndex: '2147483646', background: 'var(--color-zinc-200)', borderRadius: '0.5rem',
  });
  const dialog = el.closest('dialog[open]');
  (dialog && dialog !== el ? dialog : document.body).appendChild(shell);
  shell.animate([{ opacity: 0.35 }, { opacity: 0 }], {
    duration: tokenMilliseconds(tokens.getPropertyValue('--motion-exit-duration'), 100),
    easing: tokens.getPropertyValue('--motion-exit-ease').trim(),
  }).finished.then(() => shell.remove(), () => shell.remove());
}

/** Remove task content immediately, leaving only a non-sensitive shell. */
export function fadeOut(el: Element | null, done: () => void) {
  exitShell(el);
  done();
}
