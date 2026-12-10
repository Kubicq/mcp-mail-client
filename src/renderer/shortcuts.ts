import { useEffect, useReducer } from 'react';
import { api, onChange } from './api.js';

/** Where a shortcut works: the main window's mail view, or the window for writing a message. */
export type ShortcutScope = 'mail' | 'compose';

export interface ShortcutAction {
  id: string;
  label: string;
  group: string;
  scope: ShortcutScope;
  defaults: string[];
}

/** Every action a key can be bound to, with its default keys. */
export const ACTIONS: ShortcutAction[] = [
  { id: 'next', label: 'Další zpráva', group: 'Pohyb', scope: 'mail', defaults: ['j', 'ArrowDown'] },
  { id: 'prev', label: 'Předchozí zpráva', group: 'Pohyb', scope: 'mail', defaults: ['k', 'ArrowUp'] },
  { id: 'extendNext', label: 'Přidat do výběru další zprávu', group: 'Pohyb', scope: 'mail', defaults: ['Shift+ArrowDown', 'Shift+J'] },
  { id: 'extendPrev', label: 'Přidat do výběru předchozí zprávu', group: 'Pohyb', scope: 'mail', defaults: ['Shift+ArrowUp', 'Shift+K'] },
  { id: 'first', label: 'První zpráva v seznamu', group: 'Pohyb', scope: 'mail', defaults: ['Home'] },
  { id: 'last', label: 'Poslední zpráva v seznamu', group: 'Pohyb', scope: 'mail', defaults: ['End'] },
  { id: 'selectAll', label: 'Vybrat všechny zprávy', group: 'Pohyb', scope: 'mail', defaults: ['Ctrl+A'] },
  { id: 'search', label: 'Hledat', group: 'Pohyb', scope: 'mail', defaults: ['/'] },
  { id: 'compose', label: 'Nová zpráva', group: 'Psaní', scope: 'mail', defaults: ['c'] },
  { id: 'reply', label: 'Odpovědět', group: 'Psaní', scope: 'mail', defaults: ['r'] },
  { id: 'replyAll', label: 'Odpovědět všem', group: 'Psaní', scope: 'mail', defaults: ['a'] },
  { id: 'forward', label: 'Přeposlat', group: 'Psaní', scope: 'mail', defaults: ['f'] },
  { id: 'editDraft', label: 'Upravit koncept', group: 'Psaní', scope: 'mail', defaults: ['Enter'] },
  { id: 'send', label: 'Odeslat zprávu', group: 'Psaní', scope: 'compose', defaults: ['Ctrl+Enter'] },
  { id: 'saveDraft', label: 'Uložit koncept', group: 'Psaní', scope: 'compose', defaults: ['Ctrl+S'] },
  { id: 'archive', label: 'Archivovat', group: 'Třídění', scope: 'mail', defaults: ['e'] },
  { id: 'trash', label: 'Do koše', group: 'Třídění', scope: 'mail', defaults: ['#', 'Delete'] },
  { id: 'junk', label: 'Označit jako spam', group: 'Třídění', scope: 'mail', defaults: ['!'] },
  { id: 'flag', label: 'Hvězdička', group: 'Třídění', scope: 'mail', defaults: ['s'] },
  { id: 'unread', label: 'Označit jako nepřečtené', group: 'Třídění', scope: 'mail', defaults: ['u'] },
  { id: 'read', label: 'Označit jako přečtené', group: 'Třídění', scope: 'mail', defaults: ['Shift+U'] },
  { id: 'tags', label: 'Štítky', group: 'Třídění', scope: 'mail', defaults: ['l'] },
  { id: 'sync', label: 'Zkontrolovat poštu', group: 'Ostatní', scope: 'mail', defaults: ['F5'] },
];

const MODS = ['Ctrl', 'Alt', 'Shift'] as const;
const NAMED: Record<string, string> = { ' ': 'Space', Esc: 'Escape', Del: 'Delete', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };

/**
 * The combo a key press stands for, e.g. "Ctrl+Shift+K", "j", "#", "F5"; null for a lone modifier.
 * Letters are lower case and Shift is written out ("Shift+U"); for other characters Shift is part
 * of the character ("#" not "Shift+3"), so the same key works on any keyboard layout.
 */
export function comboOf(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(e.key)) return null;
  let key = NAMED[e.key] ?? e.key;
  const letter = key.length === 1 && key.toLowerCase() !== key.toUpperCase();
  if (letter) key = key.toLowerCase();
  // AltGr on Czech keyboards reports Ctrl+Alt: a character typed that way is just the character.
  const altGr = e.ctrlKey && e.altKey && key.length === 1 && !letter;
  const mods: string[] = [];
  if ((e.ctrlKey || e.metaKey) && !altGr) mods.push('Ctrl');
  if (e.altKey && !altGr) mods.push('Alt');
  if (e.shiftKey && (key.length > 1 || letter)) mods.push('Shift');
  return [...mods, key].join('+');
}

/** Normalise a stored combo (order of modifiers, case of letters). */
export function normCombo(c: string): string {
  const parts = c.split('+');
  const key = parts.pop() || '+';
  const mods = MODS.filter((m) => parts.some((p) => p.toLowerCase() === m.toLowerCase()));
  return [...mods, key.length === 1 ? key.toLowerCase() : key].join('+');
}

const KEY_LABEL: Record<string, string> = {
  ArrowDown: '↓',
  ArrowUp: '↑',
  ArrowLeft: '←',
  ArrowRight: '→',
  Delete: 'Del',
  Escape: 'Esc',
  Space: 'Mezerník',
  Home: 'Home',
  End: 'End',
};

/** How a combo is shown to the user: "Ctrl+Shift+K", "↓", "U". */
export function comboLabel(c: string): string {
  const parts = c.split('+');
  const key = parts.pop() || '+';
  return [...parts, KEY_LABEL[key] ?? (key.length === 1 ? key.toUpperCase() : key)].join('+');
}

/** Keys of every action: the user's own where set, otherwise the defaults. */
export function effective(bindings: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(ACTIONS.map((a) => [a.id, (bindings[a.id] ?? a.defaults).map(normCombo)]));
}

/** Keys of one scope → action id. */
export function keymap(bindings: Record<string, string[]>, scope: ShortcutScope): Map<string, string> {
  const eff = effective(bindings);
  const m = new Map<string, string>();
  for (const a of ACTIONS) if (a.scope === scope) for (const k of eff[a.id] ?? []) if (!m.has(k)) m.set(k, a.id);
  return m;
}

// ------------------------------------------------------------------ shared state for the windows

let current: Record<string, string[]> = {};
let loaded = false;
const listeners = new Set<() => void>();
const reload = () =>
  void api
    .shortcuts()
    .then((s) => {
      current = s.bindings;
      loaded = true;
      for (const l of listeners) l();
    })
    .catch(() => undefined);

onChange((c) => {
  if (c.kind === 'settings.updated' && c.data['shortcuts']) reload();
});

/** The user's shortcut bindings (changed ones only), kept up to date, also when another computer changes them. */
export function useShortcuts(): Record<string, string[]> {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(redraw);
    if (!loaded) reload();
    return () => void listeners.delete(redraw);
  }, []);
  return current;
}
