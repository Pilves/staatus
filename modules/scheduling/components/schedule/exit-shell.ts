import { motionMilliseconds } from './motion-duration';

type Shell = { element: HTMLElement; alreadyOpen: Set<Element>; remove: () => void };
const activeShells = new Set<Shell>();
let observer: MutationObserver | null = null;
let gridBudget = 0;
let gridOpen: Set<Element> | null = null;

function stopWatching() {
  if (activeShells.size) return;
  observer?.disconnect(); observer = null;
  document.removeEventListener('focusin', focused);
}
function cancelFor(open: Element) {
  for (const shell of activeShells) if (open === shell.element || !shell.alreadyOpen.has(open)) shell.remove();
}
function focused(event: FocusEvent) {
  const open = event.target instanceof Element ? event.target.closest('dialog[open], :popover-open') : null;
  if (open) cancelFor(open);
}
function watch() {
  if (observer) return;
  observer = new MutationObserver(records => {
    for (const record of records) if (record.target instanceof HTMLDialogElement && record.target.open) cancelFor(record.target);
  });
  observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
  document.addEventListener('focusin', focused);
}
export function clearExitShells() { for (const shell of activeShells) shell.remove(); }

/** Capture only the surface, never its contents, for a non-interactive exit. */
export function captureExitShell(element: HTMLElement | null, grid = false, outline = false): (() => void) | null {
  if (!element || (grid && gridBudget >= 24)) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return null;
  // A filter or navigation can remove a thousand cells at once. Bound the
  // expensive surface captures and share their overlay snapshot per frame.
  if (grid) {
    if (gridBudget++ === 0) requestAnimationFrame(() => { gridBudget = 0; gridOpen = null; });
  }
  const alreadyOpen = grid ? (gridOpen ??= new Set(document.querySelectorAll('dialog[open], :popover-open'))) : new Set(document.querySelectorAll('dialog[open], :popover-open'));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const style = getComputedStyle(element);
  const shell = document.createElement('div');
  shell.setAttribute('aria-hidden', 'true');
  shell.dataset.motionExit = '';
  if (grid) shell.dataset.motionGrid = '';
  Object.assign(shell.style, {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`,
    width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: 'border-box',
    // Grid survivors can move into the old rectangle immediately. An outline
    // signals the exit without an opaque fill covering the new content.
    background: grid || outline ? 'transparent' : style.backgroundColor === 'rgba(0, 0, 0, 0)' ? style.getPropertyValue('--surface') || 'transparent' : style.backgroundColor,
    border: grid || outline ? `1px solid color-mix(in srgb, ${style.color} 25%, transparent)` : style.border,
    borderRadius: style.borderRadius, boxShadow: grid || outline ? 'none' : style.boxShadow,
    pointerEvents: 'none', zIndex: '2147483647',
  });
  const root = getComputedStyle(document.documentElement);
  const enterDuration = motionMilliseconds(root.getPropertyValue('--motion-enter-duration'), 150);
  const easing = root.getPropertyValue('--motion-exit-ease').trim() || 'ease-in';
  return () => {
    // A replacement may already have opened before a deferred exit frame.
    if ([...document.querySelectorAll('dialog[open], :popover-open')].some(open => open === element || !alreadyOpen.has(open))) return;
    document.body.append(shell);
    const entry: Shell = { element, alreadyOpen, remove: () => { activeShells.delete(entry); shell.remove(); stopWatching(); } };
    activeShells.add(entry); watch();
    const frames = reduced ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.98)' }];
    const animation = shell.animate(frames, { duration: enterDuration * 0.8, easing });
    void animation.finished.then(entry.remove, entry.remove);
  };
}
export function fadeExitShell(element: HTMLElement | null) {
  const exit = captureExitShell(element);
  if (exit) queueMicrotask(exit);
}

/** Remove live text immediately; a noninteractive outline marks its exit. */
export function statusExitRef(element: HTMLElement | null) {
  if (!element) return;
  return () => {
    const owner = element.closest('dialog');
    const exit = captureExitShell(element, false, true);
    if (exit) requestAnimationFrame(() => { if (!element.isConnected && (!owner || (owner.isConnected && owner.open))) exit(); });
  };
}
