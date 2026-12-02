/**
 * A row action that succeeds is followed by a refresh that removes or rewrites
 * its row, and focus on it would drop to `<body>` (§3.9 "one action"). These
 * pick where focus goes instead, so the list moves on by itself.
 */

type Row = { querySelector: (selector: string) => Element | null };

/** The first enabled `selector` in the rows after `row`, then in the rows before it, nearest first. */
export function nextRowAction<T extends Row>(row: T, rows: T[], selector: string): HTMLElement | null {
  const at = rows.indexOf(row);
  for (const other of [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()]) {
    const action = other.querySelector(`${selector}:not(:disabled)`);
    if (action) return action as HTMLElement;
  }
  return null;
}

/**
 * From a row in a page list: the next row's first button; with none, the
 * section's heading while the section stays (other rows, or `rowStays`, as a
 * claimed shift does), else the page heading.
 */
export function moveFocusOn(from: Element, rowStays = false) {
  const row = from.closest('li');
  if (!row?.parentElement) return;
  const rows = [...row.parentElement.children];
  const target = nextRowAction(row, rows, 'button')
    ?? (rowStays || rows.length > 1 ? row.closest('section')?.querySelector<HTMLElement>('h2') : null)
    ?? document.querySelector<HTMLElement>('main h1');
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus();
}
