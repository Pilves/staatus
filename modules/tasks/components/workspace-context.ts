'use client';

import { createContext, useContext, type DragEvent } from 'react';
import type { TaskView } from '../server/views';
import type { Section } from './board-state';

/**
 * Where a drag would drop: a slot among the tasks a view shows in a section,
 * and the insertion line's offset; in the Week plan also the lane's date
 * (null: No date), left out by the Board and the List.
 */
export type DropAt = { sectionId: string; slot: number; y: number; day?: string | null };

export type Workspace = {
  sections: Section[];
  /** The tasks a view shows in a section, in order. */
  shown: (sectionId: string) => TaskView[];
  /** Tasks holding "Completed · Undo" for a moment before they leave the open view. */
  holding: ReadonlySet<string>;
  /** A card's React key: a task added from the dock keeps the one its pending card had. */
  keyOf: (id: string) => string;
  /** The card that holds the board's one tab stop. */
  activeId: string | null;
  readOnly: boolean;
  /** Tasks picked for the bulk bar. */
  selected: ReadonlySet<string>;
  /** ⌘/Ctrl-click or `X` toggles a task; Shift-click or Shift+X adds the run from the last toggled one. */
  select: (id: string, range: boolean) => void;
  canDrag: boolean;
  dragId: string | null;
  dropAt: DropAt | null;
  taskHref: (id: string) => string;
  dueText: (task: TaskView) => string;
  toggle: (id: string) => void;
  /** `day` (the Week plan) also sets the due date, null for No date; left out, the date stays. */
  moveTo: (id: string, sectionId: string, slot: number, how: 'drag' | 'menu' | 'key', settle?: DOMRect, day?: string | null) => void;
  renameSection: (id: string, name: string) => Promise<string | null>;
  moveSection: (id: string, index: number) => void;
  askDeleteSection: (id: string) => void;
  addSection: (name: string) => Promise<string | null>;
  drag: {
    start: (id: string, event: DragEvent<HTMLElement>) => void;
    end: () => void;
    over: (sectionId: string, event: DragEvent<HTMLElement>, day?: string | null) => void;
    leave: (sectionId: string, event: DragEvent<HTMLElement>, day?: string | null) => void;
    drop: (sectionId: string, event: DragEvent<HTMLElement>, day?: string | null) => void;
  };
};

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace outside ProjectWorkspace');
  return value;
}
