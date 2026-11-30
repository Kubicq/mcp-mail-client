import type { Database, Row } from './db/database.js';
import { ruleMatches, type Rule, type RuleAction, type RuleInput } from './playbook.js';
import type { MessageSummary } from './types.js';

/**
 * Habits: what the user does with inbox mail (moves it, deletes it, stars it), kept locally, and the
 * rules that would do the same automatically. Only the user's own actions in the app are recorded:
 * rules, the AI and server sync never land here. Nothing is applied on its own; a suggestion becomes
 * a rule only when the user creates it.
 */

/** Free-mail domains: a domain-wide rule there would hit everyone who uses that provider. */
export const PUBLIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'seznam.cz', 'email.cz', 'post.cz', 'centrum.cz', 'atlas.cz', 'volny.cz', 'tiscali.cz', 'quick.cz',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'gmx.com', 'gmx.net', 'proton.me', 'protonmail.com',
]);

export interface HabitSettings {
  /** Record the user's actions at all. */
  enabled: boolean;
  /** Forget recorded actions after this many days. */
  retentionDays: number;
}

export const DEFAULT_HABIT_SETTINGS: HabitSettings = { enabled: true, retentionDays: 90 };

/** What a suggested rule would do. */
export type HabitTarget = 'trash' | 'archive' | 'junk' | 'flag' | { folder: string };

export interface HabitSuggestion {
  /** Stable id of the pattern (used to dismiss it). */
  key: string;
  accountId: string;
  scope: 'address' | 'domain';
  /** "jan@firma.cz" or "@firma.cz" */
  value: string;
  target: HabitTarget;
  /** "actions": learnt from what the user did; "folders": from where the sender's mail already is. */
  source: 'actions' | 'folders';
  /** Messages handled the suggested way. */
  count: number;
  /** All messages considered (same sender, any outcome, including ones left in the inbox). */
  total: number;
  /** count / total */
  share: number;
  /** Of `count`, how many the user acted on without opening (strong signal for trash). */
  unopened: number;
  /** Different addresses behind a domain suggestion. */
  senders: number;
  lastAt: string;
  samples: string[];
  rule: RuleInput;
}

export interface RecordedAction {
  accountId: string;
  messageId: number;
  action: 'move' | 'flag';
  target: string;
  fromAddr: string;
  subject: string;
  wasSeen: boolean;
  date: string;
}

interface Group {
  accountId: string;
  scope: 'address' | 'domain';
  value: string;
  target: string;
  count: number;
  unopened: number;
  lastAt: string;
  samples: string[];
  addresses: Set<string>;
}

const domainOf = (addr: string) => addr.split('@')[1]?.toLowerCase() ?? '';
const now = () => new Date().toISOString();

/** Minimum number of messages and share of them handled the same way before something is suggested. */
export const HABIT_MIN_COUNT = 5;
export const HABIT_MIN_SHARE = 0.85;
/** An action reverted within this time (moved back) was a mistake, not a habit. */
const UNDO_WINDOW_MS = 24 * 3600_000;
/** Read messages left in the inbox for this long count as "kept". */
const KEPT_AFTER_MS = 3 * 24 * 3600_000;

export class HabitStore {
  constructor(private db: Database) {}

  // ----------------------------------------------------------- settings

  settings(): HabitSettings {
    const r = this.db.get<Row>(`SELECT value FROM app_settings WHERE key = 'habits'`);
    try {
      return { ...DEFAULT_HABIT_SETTINGS, ...(r ? (JSON.parse(r['value'] as string) as Partial<HabitSettings>) : {}) };
    } catch {
      return { ...DEFAULT_HABIT_SETTINGS };
    }
  }

  updateSettings(patch: Partial<HabitSettings>): HabitSettings {
    const next = { ...this.settings(), ...patch };
    next.retentionDays = Math.max(7, Math.min(3650, Math.round(Number(next.retentionDays) || DEFAULT_HABIT_SETTINGS.retentionDays)));
    this.db.run(`INSERT INTO app_settings (key, value) VALUES ('habits', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(next)]);
    return next;
  }

  // ----------------------------------------------------------- recording

  /** Store one action of the user. `at` defaults to now (tests pass their own). */
  record(a: RecordedAction, at = now()): void {
    if (!this.settings().enabled) return;
    const addr = a.fromAddr.trim().toLowerCase();
    if (!addr.includes('@')) return;
    // A second action on the same message soon after replaces the first (moved to A, then to B).
    this.markUndone(a.messageId, at);
    const age = Math.max(0, (Date.parse(at) - Date.parse(a.date)) / 3600_000) || 0;
    this.db.run(
      `INSERT INTO user_actions (at, account_id, message_id, action, target, from_addr, from_domain, subject, was_seen, age_hours)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [at, a.accountId, a.messageId, a.action, a.target, addr, domainOf(addr), a.subject.slice(0, 200), a.wasSeen ? 1 : 0, age],
    );
  }

  /** The user put a message back (to the inbox, out of the trash): its recent actions were not meant. */
  markUndone(messageId: number, at = now()): void {
    const since = new Date(Date.parse(at) - UNDO_WINDOW_MS).toISOString();
    this.db.run(`UPDATE user_actions SET undone = 1 WHERE message_id = ? AND at >= ? AND action = 'move'`, [messageId, since]);
  }

  /** The user removed the star again. */
  unflag(messageId: number): void {
    this.db.run(`UPDATE user_actions SET undone = 1 WHERE message_id = ? AND action = 'flag'`, [messageId]);
  }

  /** Forget actions older than the retention period. */
  purge(at = now()): number {
    const cutoff = new Date(Date.parse(at) - this.settings().retentionDays * 86400_000).toISOString();
    return this.db.run(`DELETE FROM user_actions WHERE at < ?`, [cutoff]).changes;
  }

  clear(): number {
    return this.db.run(`DELETE FROM user_actions`).changes;
  }

  stats(): { actions: number; since: string | null; dismissed: number } {
    const r = this.db.get<Row>(`SELECT COUNT(*) AS n, MIN(at) AS since FROM user_actions WHERE undone = 0`)!;
    const d = this.db.get<Row>(`SELECT COUNT(*) AS n FROM habit_dismissed`)!;
    return { actions: Number(r['n']), since: (r['since'] as string | null) ?? null, dismissed: Number(d['n']) };
  }

  // ----------------------------------------------------------- dismissing

  dismiss(key: string): void {
    this.db.run(`INSERT OR REPLACE INTO habit_dismissed (key, at) VALUES (?, ?)`, [key, now()]);
  }

  resetDismissed(): number {
    return this.db.run(`DELETE FROM habit_dismissed`).changes;
  }

  private dismissed(): Set<string> {
    return new Set(this.db.all<Row>(`SELECT key FROM habit_dismissed`).map((r) => r['key'] as string));
  }

  // ----------------------------------------------------------- suggestions

  /**
   * Rules that would repeat what the user keeps doing. Two sources:
   * - "actions": the recorded actions (at least HABIT_MIN_COUNT messages of one sender handled the
   *   same way, and that way for at least HABIT_MIN_SHARE of all their messages, counting the ones
   *   read and left in the inbox as "kept");
   * - "folders": where a sender's mail already sits (custom folders and the trash), so there is
   *   something to suggest before any actions have been recorded.
   * Patterns an enabled rule already handles, and dismissed ones, are left out.
   */
  suggestions(opts: { rules: Rule[]; folderLabel?: (accountId: string, path: string) => string; at?: string }): HabitSuggestion[] {
    const at = opts.at ?? now();
    const dismissed = this.dismissed();
    const label = opts.folderLabel ?? ((_a: string, p: string) => p.split(/[./]/).pop() ?? p);
    const out = [...this.fromActions(at), ...this.fromFolders()]
      .map((s) => ({ ...s, rule: ruleFor(s, label(s.accountId, typeof s.target === 'object' ? s.target.folder : '')) }))
      .filter((s) => !dismissed.has(s.key))
      .filter((s) => !coveredByRule(s, opts.rules));
    // One suggestion per pattern: recorded actions win over folder contents.
    const seen = new Set<string>();
    return out
      .filter((s) => {
        const k = `${s.accountId}|${s.scope}|${s.value}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => (a.source === b.source ? b.count - a.count : a.source === 'actions' ? -1 : 1))
      .slice(0, 30);
  }

  private fromActions(at: string): Omit<HabitSuggestion, 'rule'>[] {
    const since = new Date(Date.parse(at) - this.settings().retentionDays * 86400_000).toISOString();
    const rows = this.db.all<Row>(
      `SELECT account_id, action, target, from_addr, from_domain, subject, was_seen, at FROM user_actions WHERE undone = 0 AND at >= ? ORDER BY at DESC`,
      [since],
    );
    // Messages from each sender read and still in the inbox: the user kept them.
    const kept = new Map<string, number>();
    const keptRows = this.db.all<Row>(
      `SELECT m.account_id, lower(m.from_addr) AS a, COUNT(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE f.special_use = 'inbox' AND m.seen = 1 AND m.flagged = 0 AND m.date >= ? AND m.date <= ? GROUP BY m.account_id, lower(m.from_addr)`,
      [since, new Date(Date.parse(at) - KEPT_AFTER_MS).toISOString()],
    );
    for (const r of keptRows) kept.set(`${r['account_id']}|${r['a']}`, Number(r['n']));

    const moves = rows.filter((r) => r['action'] === 'move');
    const flags = rows.filter((r) => r['action'] === 'flag');
    // Moves: share among all moves of that sender plus the kept ones. Stars: share among all messages
    // the sender sent in the window (a star does not take a message out of the inbox).
    const out = [
      ...this.groupsToSuggestions(moves, (accountId, addrs) => addrs.reduce((n, a) => n + (kept.get(`${accountId}|${a}`) ?? 0), 0)),
      ...this.groupsToSuggestions(flags, (accountId, addrs) => this.countFrom(accountId, addrs, since)),
    ];
    return out;
  }

  private countFrom(accountId: string, addrs: string[], since: string): number {
    if (!addrs.length) return 0;
    const r = this.db.get<Row>(
      `SELECT COUNT(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE m.account_id = ? AND lower(m.from_addr) IN (${addrs.map(() => '?').join(',')}) AND m.date >= ?
         AND COALESCE(f.special_use, '') NOT IN ('sent', 'drafts')`,
      [accountId, ...addrs, since],
    );
    return Number(r?.['n'] ?? 0);
  }

  /**
   * Group rows by sender (and by domain) and keep the groups handled one way consistently.
   * `extra(account, addresses)` adds outcomes not in the rows (kept messages) to the total; for stars
   * it returns the full total instead.
   */
  private groupsToSuggestions(rows: Row[], extra: (accountId: string, addrs: string[]) => number): Omit<HabitSuggestion, 'rule'>[] {
    if (!rows.length) return [];
    const isFlag = rows[0]!['action'] === 'flag';
    const groups = new Map<string, Group>();
    const totals = new Map<string, number>();
    const add = (scope: 'address' | 'domain', value: string, r: Row) => {
      const accountId = r['account_id'] as string;
      const target = r['target'] as string;
      const tk = `${accountId}|${scope}|${value}`;
      totals.set(tk, (totals.get(tk) ?? 0) + 1);
      const k = `${tk}|${target}`;
      const g = groups.get(k) ?? { accountId, scope, value, target, count: 0, unopened: 0, lastAt: r['at'] as string, samples: [], addresses: new Set<string>() };
      g.count++;
      if (!r['was_seen']) g.unopened++;
      if (g.samples.length < 3 && r['subject'] && !g.samples.includes(r['subject'] as string)) g.samples.push(r['subject'] as string);
      g.addresses.add(r['from_addr'] as string);
      groups.set(k, g);
    };
    for (const r of rows) {
      add('address', r['from_addr'] as string, r);
      const d = r['from_domain'] as string;
      if (d && !PUBLIC_DOMAINS.has(d)) add('domain', `@${d}`, r);
    }

    const out: Omit<HabitSuggestion, 'rule'>[] = [];
    for (const g of groups.values()) {
      if (g.count < HABIT_MIN_COUNT) continue;
      // A domain is worth its own rule only when more than one address behaves the same.
      if (g.scope === 'domain' && g.addresses.size < 2) continue;
      const base = totals.get(`${g.accountId}|${g.scope}|${g.value}`) ?? g.count;
      const total = isFlag ? Math.max(g.count, extra(g.accountId, [...g.addresses])) : base + extra(g.accountId, [...g.addresses]);
      const share = g.count / total;
      if (share < HABIT_MIN_SHARE) continue;
      out.push(toSuggestion(g, total, share, 'actions'));
    }
    return dropCoveredByDomain(out);
  }

  /**
   * Where each sender's mail is now: a sender whose messages are (almost) all in one custom folder
   * or in the trash. Junk and archive are left out (the server's spam filter and "done" mail).
   */
  private fromFolders(): Omit<HabitSuggestion, 'rule'>[] {
    const rows = this.db.all<Row>(
      `SELECT m.account_id, lower(m.from_addr) AS a, f.path, f.special_use AS su, COUNT(*) AS n, MAX(m.date) AS last,
              SUM(CASE WHEN m.seen = 0 THEN 1 ELSE 0 END) AS unseen
       FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE m.from_addr LIKE '%@%' AND COALESCE(f.special_use, '') NOT IN ('sent', 'drafts', 'junk', 'all', 'flagged')
       GROUP BY m.account_id, lower(m.from_addr), f.id`,
    );
    const samples = (accountId: string, addrs: string[], path: string) =>
      this.db
        .all<Row>(
          `SELECT DISTINCT m.subject FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE m.account_id = ? AND f.path = ? AND lower(m.from_addr) IN (${addrs.map(() => '?').join(',')}) ORDER BY m.date DESC LIMIT 3`,
          [accountId, path, ...addrs],
        )
        .map((r) => r['subject'] as string);

    const groups = new Map<string, Group & { path: string }>();
    const totals = new Map<string, number>();
    const add = (scope: 'address' | 'domain', value: string, r: Row) => {
      const accountId = r['account_id'] as string;
      const n = Number(r['n']);
      const tk = `${accountId}|${scope}|${value}`;
      totals.set(tk, (totals.get(tk) ?? 0) + n);
      const su = r['su'] as string | null;
      if (su && su !== 'trash') return; // inbox, archive: no rule to suggest
      const target = su === 'trash' ? 'trash' : (r['path'] as string);
      const k = `${tk}|${target}`;
      const g = groups.get(k) ?? { accountId, scope, value, target, path: r['path'] as string, count: 0, unopened: 0, lastAt: r['last'] as string, samples: [], addresses: new Set<string>() };
      g.count += n;
      g.unopened += Number(r['unseen']);
      if ((r['last'] as string) > g.lastAt) g.lastAt = r['last'] as string;
      g.addresses.add(r['a'] as string);
      groups.set(k, g);
    };
    for (const r of rows) {
      const a = r['a'] as string;
      add('address', a, r);
      const d = domainOf(a);
      if (d && !PUBLIC_DOMAINS.has(d)) add('domain', `@${d}`, r);
    }
    const out: Omit<HabitSuggestion, 'rule'>[] = [];
    for (const g of groups.values()) {
      if (g.count < HABIT_MIN_COUNT) continue;
      if (g.scope === 'domain' && g.addresses.size < 2) continue;
      const total = totals.get(`${g.accountId}|${g.scope}|${g.value}`) ?? g.count;
      const share = g.count / total;
      if (share < HABIT_MIN_SHARE) continue;
      g.samples = samples(g.accountId, [...g.addresses], g.path);
      out.push(toSuggestion(g, total, share, 'folders'));
    }
    return dropCoveredByDomain(out);
  }
}

function toSuggestion(g: Group, total: number, share: number, source: 'actions' | 'folders'): Omit<HabitSuggestion, 'rule'> {
  const target: HabitTarget = ['trash', 'archive', 'junk', 'flag'].includes(g.target) ? (g.target as HabitTarget) : { folder: g.target };
  return {
    key: `${source === 'actions' ? 'a' : 'f'}|${g.accountId}|${g.scope}|${g.value}|${g.target}`,
    accountId: g.accountId,
    scope: g.scope,
    value: g.value,
    target,
    source,
    count: g.count,
    total,
    share: Math.round(share * 100) / 100,
    unopened: g.unopened,
    senders: g.addresses.size,
    lastAt: g.lastAt,
    samples: g.samples,
  };
}

/** A domain suggestion makes the same suggestion for each of its addresses redundant. */
function dropCoveredByDomain<T extends Omit<HabitSuggestion, 'rule'>>(list: T[]): T[] {
  const domains = new Set(list.filter((s) => s.scope === 'domain').map((s) => `${s.accountId}|${s.value}|${JSON.stringify(s.target)}`));
  return list.filter((s) => s.scope === 'domain' || !domains.has(`${s.accountId}|@${domainOf(s.value)}|${JSON.stringify(s.target)}`));
}

const TARGET_TEXT: Record<'trash' | 'archive' | 'junk' | 'flag', string> = {
  trash: 'mazat (do koše)',
  archive: 'archivovat',
  junk: 'přesouvat do nevyžádané pošty',
  flag: 'označovat hvězdičkou',
};

export function targetText(t: HabitTarget, folderLabel?: string): string {
  return typeof t === 'object' ? `přesouvat do složky ${folderLabel || t.folder}` : TARGET_TEXT[t];
}

function ruleFor(s: Omit<HabitSuggestion, 'rule'>, folderLabel: string): RuleInput {
  const actions: RuleAction[] = s.target === 'flag' ? [{ type: 'flag' }] : [{ type: 'move', folder: typeof s.target === 'object' ? s.target.folder : s.target }];
  return {
    name: `${s.scope === 'address' ? 'Od' : 'Z domény'} ${s.value} → ${targetText(s.target, folderLabel)}`,
    accountId: s.accountId,
    match: 'all',
    conditions: [{ field: 'from', op: s.scope === 'address' ? 'equals' : 'ends_with', value: s.value }],
    actions,
    stop: s.target !== 'flag',
    enabled: true,
  };
}

/** Does an enabled rule already do this for this sender? */
function coveredByRule(s: HabitSuggestion, rules: Rule[]): boolean {
  const probe = { from: { name: '', address: s.scope === 'address' ? s.value : `x${s.value}` }, to: [], cc: [], subject: s.samples[0] ?? '', text: '', hasAttachments: false };
  return rules.some(
    (r) =>
      r.enabled &&
      (!r.accountId || r.accountId === s.accountId) &&
      ruleMatches(r, probe) &&
      r.actions.some((a) => (s.target === 'flag' ? a.type === 'flag' : a.type === 'move')),
  );
}

/** What gets recorded for a message the user acted on; null when it is not an inbox message. */
export function actionFor(m: MessageSummary, action: 'move' | 'flag', target: string): RecordedAction | null {
  if (m.folderSpecialUse !== 'inbox' || !m.from?.address) return null;
  return { accountId: m.accountId, messageId: m.id, action, target, fromAddr: m.from.address, subject: m.subject, wasSeen: m.flags.seen, date: m.date };
}
