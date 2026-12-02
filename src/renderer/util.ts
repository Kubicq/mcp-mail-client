import type { Address } from './api.js';
import type { CSSProperties } from 'react';

export function fmtDate(iso: string, long = false): string {
  const d = new Date(iso);
  const now = new Date();
  if (long) return d.toLocaleString('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' });
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'včera';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' });
  return d.toLocaleDateString('cs-CZ');
}

export const who = (a: Address | null | undefined) => (a ? a.name || a.address : '');
export const full = (a: Address | string) => (typeof a === 'string' ? a : a.name ? `${a.name} <${a.address}>` : a.address);

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "a@b.cz, Jana <j@x.cz>" → Address list */
export function parseAddresses(s: string): Address[] {
  return s
    .split(/[,;]\s*/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = x.match(/^(.*)<([^>]+)>$/);
      return m ? { name: m[1]!.trim().replace(/^"|"$/g, ''), address: m[2]!.trim() } : { name: '', address: x };
    });
}

export const joinAddresses = (l: (Address | string)[] | undefined) => (l ?? []).map(full).join(', ');

export function initials(s: string): string {
  const p = s.replace(/<.*>/, '').trim().split(/\s+/);
  return ((p[0]?.[0] ?? '') + (p[1]?.[0] ?? '')).toUpperCase() || '?';
}

/** Well separated hues for account tints: blue, green, orange, purple, rose, teal, yellow, indigo. */
const ACCOUNT_HUES = [212, 150, 30, 280, 345, 185, 52, 245];

/**
 * A hue per account for the subtle background tint (only when there is more than one account).
 * Taken from the e-mail address, so every computer gives the same account the same color; two
 * accounts never share one while there are free hues left.
 */
export function accountHues(accounts: { id: string; email: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  if (accounts.length < 2) return out;
  const used = new Set<number>();
  for (const a of [...accounts].sort((x, y) => x.email.localeCompare(y.email))) {
    let i = hue(a.email.toLowerCase()) % ACCOUNT_HUES.length;
    for (let k = 0; k < ACCOUNT_HUES.length && used.has(i); k++) i = (i + 1) % ACCOUNT_HUES.length;
    used.add(i);
    out.set(a.id, ACCOUNT_HUES[i]!);
  }
  return out;
}

/** Style that tints an element in the account's color (see .acc-tint in styles.css). */
export function accountTint(hues: Map<string, number>, accountId: string | undefined): CSSProperties | undefined {
  const h = accountId ? hues.get(accountId) : undefined;
  return h === undefined ? undefined : ({ '--acc-h': h } as CSSProperties);
}

/** Stable pastel color per sender. */
export function hue(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export const FOLDER_LABEL: Record<string, string> = {
  inbox: 'Doručené',
  sent: 'Odeslané',
  drafts: 'Koncepty',
  trash: 'Koš',
  junk: 'Spam',
  archive: 'Archiv',
  all: 'Všechny',
  flagged: 'S hvězdičkou',
};

export const FOLDER_ICON: Record<string, string> = {
  inbox: '📥',
  sent: '📤',
  drafts: '📝',
  trash: '🗑',
  junk: '⚠',
  archive: '🗄',
  all: '✉',
  flagged: '★',
};

export const PRIORITY_LABEL: Record<string, string> = { urgent: 'Naléhavé', high: 'Vysoká', normal: 'Normální', low: 'Nízká' };

/**
 * Display names for an account's folders: special folders get their Czech name, others their path.
 * If two would read the same (e.g. "Archive" and "Archiv"), the path is added so they can be told apart.
 */
export function folderLabels(folders: { path: string; specialUse: string | null }[]): Map<string, string> {
  const base = folders.map((f) => ({ path: f.path, label: (f.specialUse && FOLDER_LABEL[f.specialUse]) || f.path }));
  const count = new Map<string, number>();
  for (const b of base) count.set(b.label.toLowerCase(), (count.get(b.label.toLowerCase()) ?? 0) + 1);
  return new Map(base.map((b) => [b.path, (count.get(b.label.toLowerCase()) ?? 0) > 1 && b.label !== b.path ? `${b.label} (${b.path})` : b.label]));
}

/** Choices for automatic emptying of the trash (days; 0 = never). */
export const TRASH_RETENTION: [number, string][] = [
  [0, 'nikdy'],
  [7, 'po 7 dnech'],
  [14, 'po 14 dnech'],
  [30, 'po 30 dnech'],
  [60, 'po 60 dnech'],
  [90, 'po 90 dnech'],
];
