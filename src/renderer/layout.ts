import { useSyncExternalStore } from 'react';

/** Pane sizes and arrangement of the mail view; remembered across restarts. */
export interface Layout {
  /** "columns" = list beside the message; "rows" = list above the message. */
  orientation: 'columns' | 'rows';
  sidebarWidth: number;
  /** List width in the columns layout. */
  listWidth: number;
  /** List height in the rows layout. */
  listHeight: number;
  chatWidth: number;
  /** Message list rows: full (avatar, subject, snippet, tags) or compact (one or two lines). */
  density: 'comfortable' | 'compact';
  /** Message list order, as "<key>:<direction>" (see SORTS in MessageList). */
  sort: string;
}

export const DEFAULT_LAYOUT: Layout = { orientation: 'columns', sidebarWidth: 232, listWidth: 380, listHeight: 320, chatWidth: 380, density: 'comfortable', sort: 'date:newest' };

/** Allowed range of each size (px). */
export const LIMITS: Record<Exclude<keyof Layout, 'orientation' | 'density' | 'sort'>, [number, number]> = {
  sidebarWidth: [170, 420],
  listWidth: [260, 900],
  listHeight: [140, 900],
  chatWidth: [300, 760],
};

const KEY = 'layout';
const listeners = new Set<() => void>();

function load(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Layout>;
    return { ...DEFAULT_LAYOUT, ...v };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

let current = load();

export function getLayout(): Layout {
  return current;
}

export const clampSize = (key: keyof typeof LIMITS, px: number) => Math.round(Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], px)));

/** Change part of the layout. `persist: false` while dragging (saved on release). */
export function setLayout(patch: Partial<Layout>, persist = true): void {
  current = { ...current, ...patch };
  if (persist) localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}

export function useLayout(): Layout {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
