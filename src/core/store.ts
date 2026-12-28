import type { Database, Row } from './db/database.js';
import { isHiddenTag } from './tags.js';
import type {
  Account,
  Address,
  AttachmentInfo,
  Change,
  ChangeKind,
  Folder,
  MessageDetail,
  MessageFlags,
  MessageSummary,
  Receipt,
  ReceiptKind,
  SearchQuery,
  SearchResult,
  SpecialUse,
  Tracking,
  Unsubscribe,
  UnsubscribeStatus,
} from './types.js';
import { unsubscribeFromHtml } from './mime/parse.js';
import { findTracking } from './tracking.js';

const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** The stored unsubscribe JSON as shown: null when there is none ('{}') or it was not looked for yet. */
const unsubscribeOf = (s: string | null): Unsubscribe | null => {
  const u = json<Unsubscribe | null>(s, null);
  return u && (u.url || u.mailto) ? u : null;
};

/** The stored tracking JSON as shown: null when there is none ('{}') or it was not looked for yet. */
const trackingOf = (s: string | null): Tracking | null => {
  const t = json<Tracking | null>(s, null);
  return t && t.url ? t : null;
};

/** An unsubscribe as computers share it: what was done, or that it was forgotten. */
export type UnsubscribeRecord = { address: string; updatedAt: string } & (
  | { deleted: true }
  | { deleted?: undefined; method: UnsubscribeStatus['method']; state: 'done' | 'pending'; target: string; detail: string }
);

/** Senders may take a few days to act on an unsubscribe; newsletters that come later mean it did not work. */
export const UNSUBSCRIBE_GRACE_DAYS = 5;

/** Row shape written by the sync engine when a message header arrives. */
export interface MessageInsert {
  accountId: string;
  folderId: number;
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  from: Address | null;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  date: string;
  size: number;
  flags: MessageFlags;
  hasAttachments: boolean;
  attachments: Omit<AttachmentInfo, 'id'>[];
  /** Set when the message is a receipt that is kept off the lists and shown on the message it confirms. */
  receipt?: { for: string; kind: ReceiptKind; by: string } | null;
  /** From the List-Unsubscribe header; null = none in the header (the body may still have a link). */
  unsubscribe?: Unsubscribe | null;
}

export interface BodyUpdate {
  text: string;
  html: string | null;
  /** From the List-Unsubscribe header of the full source. */
  unsubscribe?: Unsubscribe | null;
  /** Attachment metadata from the parsed source; replaces structure-derived rows when given. */
  attachments?: Omit<AttachmentInfo, 'id'>[];
}

const addrText = (list: (Address | null)[]): string =>
  list
    .filter((a): a is Address => !!a)
    .map((a) => `${a.name} ${a.address}`)
    .join(' ');

export function makeSnippet(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

/** Turn free user text into a safe FTS5 query: every token is quoted and prefix-matched. */
export function ftsQuery(input: string): string | null {
  const tokens = input
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t}"*`).join(' ');
}

/**
 * All persistence for the core. Synchronous (node:sqlite) and the single source of truth for the
 * UI and the MCP server; the IMAP server is the source of truth for mail, this is its cache.
 */
export class Store {
  constructor(readonly db: Database) {}

  // ---------------------------------------------------------------- accounts

  private rowToAccount(r: Row): Account {
    return {
      id: r['id'] as string,
      name: r['name'] as string,
      email: r['email'] as string,
      displayName: r['display_name'] as string,
      imap: json(r['imap_json'], {} as Account['imap']),
      smtp: json(r['smtp_json'], {} as Account['smtp']),
      signature: r['signature'] as string,
      syncEnabled: !!r['sync_enabled'],
      settings: json(r['settings_json'], {} as Account['settings']),
      aiPolicy: json(r['ai_policy_json'], {} as Account['aiPolicy']),
      createdAt: r['created_at'] as string,
    };
  }

  /** When the shared part of an account's settings was last edited here; '' = never (synchronization). */
  prefsUpdatedAt(id: string): string {
    const r = this.db.get('SELECT prefs_updated_at FROM accounts WHERE id = ?', [id]);
    return (r?.['prefs_updated_at'] as string | null | undefined) ?? '';
  }

  touchPrefs(id: string, at: string): void {
    this.db.run('UPDATE accounts SET prefs_updated_at = ? WHERE id = ?', [at, id]);
  }

  listAccounts(): Account[] {
    return this.db.all('SELECT * FROM accounts ORDER BY created_at').map((r) => this.rowToAccount(r));
  }

  getAccount(id: string): Account | undefined {
    const r = this.db.get('SELECT * FROM accounts WHERE id = ?', [id]);
    return r ? this.rowToAccount(r) : undefined;
  }

  saveAccount(a: Account): void {
    this.db.run(
      `INSERT INTO accounts (id, name, email, display_name, imap_json, smtp_json, signature, sync_enabled,
         settings_json, ai_policy_json, created_at)
       VALUES (:id, :name, :email, :displayName, :imap, :smtp, :signature, :syncEnabled, :settings, :aiPolicy, :createdAt)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email,
         display_name = excluded.display_name, imap_json = excluded.imap_json, smtp_json = excluded.smtp_json,
         signature = excluded.signature, sync_enabled = excluded.sync_enabled,
         settings_json = excluded.settings_json, ai_policy_json = excluded.ai_policy_json`,
      { ...a },
    );
  }

  deleteAccount(id: string): void {
    this.db.transaction(() => {
      this.db.run(
        'DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE account_id = ?)',
        [id],
      );
      this.db.run('DELETE FROM accounts WHERE id = ?', [id]);
    });
  }

  // ----------------------------------------------------------------- folders

  private rowToFolder(r: Row): Folder {
    return {
      id: r['id'] as number,
      accountId: r['account_id'] as string,
      path: r['path'] as string,
      name: r['name'] as string,
      delimiter: r['delimiter'] as string,
      specialUse: (r['special_use'] as SpecialUse | null) ?? null,
      subscribed: !!r['subscribed'],
      total: Number(r['total'] ?? 0),
      unread: Number(r['unread'] ?? 0),
      lastSync: (r['last_sync'] as string | null) ?? null,
    };
  }

  private folderSelect = `SELECT f.*,
      (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id AND m.receipt_for IS NULL) AS total,
      (SELECT COUNT(*) FROM messages m WHERE m.folder_id = f.id AND m.seen = 0 AND m.receipt_for IS NULL) AS unread
    FROM folders f`;

  listFolders(accountId: string): Folder[] {
    return this.db
      .all(`${this.folderSelect} WHERE f.account_id = ? ORDER BY (f.special_use = 'inbox') DESC, f.path`, [accountId])
      .map((r) => this.rowToFolder(r));
  }

  getFolder(accountId: string, pathOrSpecial: string): Folder | undefined {
    const r =
      this.db.get(`${this.folderSelect} WHERE f.account_id = ? AND f.path = ?`, [accountId, pathOrSpecial]) ??
      this.db.get(`${this.folderSelect} WHERE f.account_id = ? AND f.special_use = ? ORDER BY f.id LIMIT 1`, [
        accountId,
        pathOrSpecial.toLowerCase(),
      ]);
    return r ? this.rowToFolder(r) : undefined;
  }

  getFolderById(id: number): Folder | undefined {
    const r = this.db.get(`${this.folderSelect} WHERE f.id = ?`, [id]);
    return r ? this.rowToFolder(r) : undefined;
  }

  upsertFolder(f: {
    accountId: string;
    path: string;
    name: string;
    delimiter: string;
    specialUse: SpecialUse | null;
    subscribed: boolean;
  }): { id: number; created: boolean } {
    const existing = this.db.get<{ id: number }>('SELECT id FROM folders WHERE account_id = ? AND path = ?', [
      f.accountId,
      f.path,
    ]);
    if (existing) {
      this.db.run('UPDATE folders SET name = ?, delimiter = ?, special_use = ?, subscribed = ? WHERE id = ?', [
        f.name,
        f.delimiter,
        f.specialUse,
        f.subscribed,
        existing.id,
      ]);
      return { id: existing.id, created: false };
    }
    const r = this.db.run(
      'INSERT INTO folders (account_id, path, name, delimiter, special_use, subscribed) VALUES (?, ?, ?, ?, ?, ?)',
      [f.accountId, f.path, f.name, f.delimiter, f.specialUse, f.subscribed],
    );
    return { id: r.lastInsertRowid, created: true };
  }

  /**
   * A folder renamed on the server: move it and its subfolders to the new path, keeping their ids,
   * so the downloaded mail stays (it is not fetched again).
   */
  renameFolder(accountId: string, from: string, to: string, delimiter: string): void {
    const rows = this.db.all<{ id: number; path: string }>('SELECT id, path FROM folders WHERE account_id = ?', [accountId]);
    this.db.transaction(() => {
      for (const r of rows) {
        const sub = r.path.startsWith(from + delimiter);
        if (r.path !== from && !sub) continue;
        const path = to + r.path.slice(from.length);
        this.db.run('DELETE FROM folders WHERE account_id = ? AND path = ? AND id != ?', [accountId, path, r.id]);
        this.db.run('UPDATE folders SET path = ?, name = ? WHERE id = ?', [path, path.split(delimiter).pop() ?? path, r.id]);
      }
    });
  }

  deleteFolder(id: number): void {
    this.db.transaction(() => {
      this.db.run('DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE folder_id = ?)', [id]);
      this.db.run('DELETE FROM folders WHERE id = ?', [id]);
    });
  }

  /** `seenUid`: highest UID ever downloaded from the folder (also of messages deleted since). */
  getFolderSyncState(id: number): { uidvalidity: string | null; highestModseq: string | null; seenUid: number } {
    const r = this.db.get('SELECT uidvalidity, highest_modseq, seen_uid FROM folders WHERE id = ?', [id]);
    return {
      uidvalidity: (r?.['uidvalidity'] as string | null) ?? null,
      highestModseq: (r?.['highest_modseq'] as string | null) ?? null,
      seenUid: Number(r?.['seen_uid'] ?? 0),
    };
  }

  setFolderSyncState(id: number, s: { uidvalidity: string; highestModseq: string | null; seenUid: number }): void {
    this.db.run('UPDATE folders SET uidvalidity = ?, highest_modseq = ?, seen_uid = ?, last_sync = ? WHERE id = ?', [
      s.uidvalidity,
      s.highestModseq,
      s.seenUid,
      new Date().toISOString(),
      id,
    ]);
  }

  /** UIDVALIDITY changed: the server renumbered the folder, local cache is invalid. */
  clearFolderMessages(folderId: number): void {
    this.db.transaction(() => {
      this.db.run('DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE folder_id = ?)', [folderId]);
      this.db.run('DELETE FROM messages WHERE folder_id = ?', [folderId]);
    });
  }

  // ---------------------------------------------------------------- messages

  maxUid(folderId: number): number {
    return Number(this.db.get('SELECT MAX(uid) AS m FROM messages WHERE folder_id = ?', [folderId])?.['m'] ?? 0);
  }

  localUids(folderId: number): Map<number, { id: number; flagsKey: string }> {
    const rows = this.db.all(
      'SELECT id, uid, seen, flagged, answered, draft, keywords_json FROM messages WHERE folder_id = ?',
      [folderId],
    );
    const map = new Map<number, { id: number; flagsKey: string }>();
    for (const r of rows) {
      map.set(r['uid'] as number, {
        id: r['id'] as number,
        flagsKey: `${r['seen']}${r['flagged']}${r['answered']}${r['draft']}|${r['keywords_json']}`,
      });
    }
    return map;
  }

  /** Find the thread a new message belongs to (parent by References/In-Reply-To, or orphaned children). */
  private resolveThread(m: MessageInsert): string {
    const refs = [...m.references, ...(m.inReplyTo ? [m.inReplyTo] : [])].filter(Boolean);
    if (refs.length) {
      const ph = refs.map(() => '?').join(',');
      const parent = this.db.get<{ thread_id: string }>(
        `SELECT thread_id FROM messages WHERE account_id = ? AND message_id IN (${ph}) LIMIT 1`,
        [m.accountId, ...refs],
      );
      if (parent) return parent.thread_id;
    }
    if (m.messageId) {
      const sameOrChild = this.db.get<{ thread_id: string }>(
        'SELECT thread_id FROM messages WHERE account_id = ? AND (message_id = ? OR in_reply_to = ?) LIMIT 1',
        [m.accountId, m.messageId, m.messageId],
      );
      if (sameOrChild) return sameOrChild.thread_id;
    }
    return refs[0] ?? m.messageId ?? `local:${m.folderId}:${m.uid}`;
  }

  /** Local id of a message by its Message-ID header, preferring copies outside Drafts and Sent. */
  findByMessageId(accountId: string, messageId: string): number | undefined {
    const r = this.db.get<{ id: number }>(
      `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id
        WHERE m.account_id = ? AND m.message_id = ?
        ORDER BY CASE WHEN f.special_use IN ('drafts', 'sent') THEN 1 ELSE 0 END, m.id LIMIT 1`,
      [accountId, messageId],
    );
    return r?.id;
  }

  insertMessage(m: MessageInsert): number {
    return this.db.transaction(() => {
      const threadId = this.resolveThread(m);
      const r = this.db.run(
        `INSERT INTO messages (account_id, folder_id, uid, message_id, in_reply_to, references_json, thread_id,
           subject, from_name, from_addr, to_json, cc_json, bcc_json, reply_to_json, date, size,
           seen, flagged, answered, draft, keywords_json, has_attachments, folder_since,
           receipt_for, receipt_kind, receipt_by, unsubscribe_json)
         VALUES (:accountId, :folderId, :uid, :messageId, :inReplyTo, :references, :threadId,
           :subject, :fromName, :fromAddr, :to, :cc, :bcc, :replyTo, :date, :size,
           :seen, :flagged, :answered, :draft, :keywords, :hasAttachments, :folderSince,
           :receiptFor, :receiptKind, :receiptBy, :unsubscribe)
         ON CONFLICT(folder_id, uid) DO NOTHING`,
        {
          ...m,
          threadId,
          fromName: m.from?.name ?? '',
          fromAddr: m.from?.address ?? '',
          seen: m.flags.seen,
          flagged: m.flags.flagged,
          answered: m.flags.answered,
          draft: m.flags.draft,
          keywords: m.flags.keywords,
          folderSince: new Date().toISOString(),
          receiptFor: m.receipt?.for ?? null,
          receiptKind: m.receipt?.kind ?? null,
          receiptBy: m.receipt?.by ?? null,
          unsubscribe: m.unsubscribe ? JSON.stringify(m.unsubscribe) : null,
        },
      );
      if (!r.changes) {
        return this.db.get<{ id: number }>('SELECT id FROM messages WHERE folder_id = ? AND uid = ?', [
          m.folderId,
          m.uid,
        ])!.id;
      }
      const id = r.lastInsertRowid;
      // A late-arriving parent: pull its orphaned replies into this thread.
      if (m.messageId) {
        this.db.run('UPDATE messages SET thread_id = ? WHERE account_id = ? AND in_reply_to = ? AND thread_id != ?', [
          threadId,
          m.accountId,
          m.messageId,
          threadId,
        ]);
      }
      if (m.receipt) {
        this.db.run('INSERT OR IGNORE INTO receipts (account_id, message_id, kind, recipient, date) VALUES (?, ?, ?, ?, ?)', [
          m.accountId,
          m.receipt.for,
          m.receipt.kind,
          m.receipt.by,
          m.date,
        ]);
      }
      this.replaceAttachments(id, m.attachments);
      this.db.run('INSERT INTO messages_fts (rowid, subject, addresses, body, attachments) VALUES (?, ?, ?, ?, ?)', [
        id,
        m.subject,
        addrText([m.from, ...m.to, ...m.cc, ...m.bcc]),
        '',
        m.attachments.map((a) => a.filename).join(' '),
      ]);
      return id;
    });
  }

  private replaceAttachments(messageId: number, list: Omit<AttachmentInfo, 'id'>[]): void {
    this.db.run('DELETE FROM attachments WHERE message_id = ?', [messageId]);
    for (const a of list) {
      this.db.run(
        'INSERT INTO attachments (message_id, filename, content_type, size, part_id, inline, content_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [messageId, a.filename, a.contentType, a.size, a.partId, a.inline, a.contentId],
      );
    }
  }

  setBody(id: number, b: BodyUpdate): void {
    this.db.transaction(() => {
      this.db.run('UPDATE messages SET body_text = ?, body_html = ?, body_fetched = 1, snippet = ? WHERE id = ?', [
        b.text,
        b.html,
        makeSnippet(b.text),
        id,
      ]);
      this.fillUnsubscribe(id, b.html, b.unsubscribe);
      this.fillTracking(id, b.text, b.html);
      if (b.attachments) {
        this.replaceAttachments(id, b.attachments);
        this.db.run('UPDATE messages SET has_attachments = ? WHERE id = ?', [
          b.attachments.some((a) => !a.inline),
          id,
        ]);
      }
      const names = this.db
        .all<{ filename: string }>('SELECT filename FROM attachments WHERE message_id = ?', [id])
        .map((a) => a.filename)
        .join(' ');
      this.db.run('UPDATE messages_fts SET body = ?, attachments = ? WHERE rowid = ?', [b.text, names, id]);
    });
  }

  /**
   * Where to unsubscribe: the header (from the full source, else the one stored at sync), else the
   * link in the HTML; '{}' when there is none, so the message is not looked at again.
   */
  private fillUnsubscribe(id: number, html: string | null, fromSource?: Unsubscribe | null): void {
    const cur = this.db.get<{ unsubscribe_json: string | null }>('SELECT unsubscribe_json FROM messages WHERE id = ?', [id])?.unsubscribe_json;
    const stored = cur ? json<Unsubscribe>(cur, {}) : null;
    const fromHeader = fromSource ?? (stored && (stored.url || stored.mailto) && !stored.fromBody ? stored : null);
    const v = fromHeader ?? unsubscribeFromHtml(html) ?? {};
    this.db.run('UPDATE messages SET unsubscribe_json = ? WHERE id = ?', [JSON.stringify(v), id]);
  }

  /**
   * Messages downloaded before unsubscribe links were looked for: look in their stored HTML, a batch
   * at a time. Returns how many were done (0 = nothing left).
   */
  backfillUnsubscribe(limit = 200): number {
    const rows = this.db.all<{ id: number; body_html: string | null }>(
      'SELECT id, body_html FROM messages WHERE unsubscribe_json IS NULL AND body_fetched = 1 LIMIT ?',
      [limit],
    );
    if (!rows.length) return 0;
    this.db.transaction(() => {
      for (const r of rows) this.db.run('UPDATE messages SET unsubscribe_json = ? WHERE id = ?', [JSON.stringify(unsubscribeFromHtml(r.body_html) ?? {}), r.id]);
    });
    return rows.length;
  }

  /** The parcel tracking link of a shipping e-mail; '{}' when there is none, so it is not looked at again. */
  private fillTracking(id: number, text: string, html: string | null): void {
    const r = this.db.get<{ from_addr: string | null; from_name: string | null; subject: string | null }>(
      'SELECT from_addr, from_name, subject FROM messages WHERE id = ?',
      [id],
    );
    const t = findTracking({ fromAddress: r?.from_addr, fromName: r?.from_name, subject: r?.subject, text, html });
    this.db.run('UPDATE messages SET tracking_json = ? WHERE id = ?', [JSON.stringify(t ?? {}), id]);
  }

  /**
   * Messages downloaded before tracking links were looked for: look in their stored body, a batch at
   * a time. Returns how many were done (0 = nothing left).
   */
  backfillTracking(limit = 200): number {
    const rows = this.db.all<{ id: number; from_addr: string | null; from_name: string | null; subject: string | null; body_text: string | null; body_html: string | null }>(
      'SELECT id, from_addr, from_name, subject, body_text, body_html FROM messages WHERE tracking_json IS NULL AND body_fetched = 1 LIMIT ?',
      [limit],
    );
    if (!rows.length) return 0;
    this.db.transaction(() => {
      for (const r of rows) {
        const t = findTracking({ fromAddress: r.from_addr, fromName: r.from_name, subject: r.subject, text: r.body_text, html: r.body_html });
        this.db.run('UPDATE messages SET tracking_json = ? WHERE id = ?', [JSON.stringify(t ?? {}), r.id]);
      }
    });
    return rows.length;
  }

  setFlags(id: number, f: MessageFlags): void {
    this.db.run('UPDATE messages SET seen = ?, flagged = ?, answered = ?, draft = ?, keywords_json = ? WHERE id = ?', [
      f.seen,
      f.flagged,
      f.answered,
      f.draft,
      f.keywords,
      id,
    ]);
  }

  deleteMessage(id: number): void {
    this.db.transaction(() => {
      this.db.run('DELETE FROM messages_fts WHERE rowid = ?', [id]);
      this.db.run('DELETE FROM messages WHERE id = ?', [id]);
    });
  }

  /** Message moved on the server: keep the local row (and its body) but point it at the new folder/UID. */
  relocateMessage(id: number, folderId: number, uid: number): void {
    this.db.run('UPDATE messages SET folder_id = ?, uid = ?, folder_since = ? WHERE id = ?', [folderId, uid, new Date().toISOString(), id]);
  }

  /** Messages that have been in a folder since before `cutoff` (ISO); used to empty the trash. */
  idsInFolderSince(folderId: number, cutoff?: string): number[] {
    return this.db
      .all<{ id: number }>(
        cutoff ? 'SELECT id FROM messages WHERE folder_id = ? AND COALESCE(folder_since, date) < ?' : 'SELECT id FROM messages WHERE folder_id = ?',
        cutoff ? [folderId, cutoff] : [folderId],
      )
      .map((r) => r.id);
  }

  private summarySelect = `SELECT m.id, m.account_id, m.uid, m.message_id, m.thread_id, m.subject, m.from_name,
      m.from_addr, m.to_json, m.cc_json, m.date, m.seen, m.flagged, m.answered, m.draft, m.keywords_json,
      m.has_attachments, m.snippet, m.size, m.unsubscribe_json, m.tracking_json, f.path AS folder_path, f.special_use AS folder_special
    FROM messages m JOIN folders f ON f.id = m.folder_id`;

  private rowToSummary(r: Row): MessageSummary {
    return {
      id: r['id'] as number,
      accountId: r['account_id'] as string,
      folder: r['folder_path'] as string,
      folderSpecialUse: (r['folder_special'] as SpecialUse | null) ?? null,
      uid: r['uid'] as number,
      messageId: (r['message_id'] as string | null) ?? null,
      threadId: r['thread_id'] as string,
      subject: r['subject'] as string,
      from: r['from_addr'] ? { name: r['from_name'] as string, address: r['from_addr'] as string } : null,
      to: json(r['to_json'], []),
      cc: json(r['cc_json'], []),
      date: r['date'] as string,
      flags: {
        seen: !!r['seen'],
        flagged: !!r['flagged'],
        answered: !!r['answered'],
        draft: !!r['draft'],
        keywords: json(r['keywords_json'], []),
      },
      hasAttachments: !!r['has_attachments'],
      snippet: r['snippet'] as string,
      size: r['size'] as number,
      unsubscribe: unsubscribeOf(r['unsubscribe_json'] as string | null),
      tracking: trackingOf(r['tracking_json'] as string | null),
    };
  }

  /** Is a message with this Message-ID stored for the account (in any folder)? */
  hasMessageId(accountId: string, messageId: string): boolean {
    return !!this.db.get('SELECT 1 FROM messages WHERE account_id = ? AND message_id = ? LIMIT 1', [accountId, messageId]);
  }

  /** Fill in the receipts that came back for these messages (one query for the whole list). */
  withReceipts<T extends MessageSummary>(list: T[]): T[] {
    const keyed = list.filter((m) => m.messageId);
    if (!keyed.length) return list;
    const rows = this.db.all(
      `SELECT account_id, message_id AS receipt_for, kind AS receipt_kind, recipient AS receipt_by, date FROM receipts
        WHERE message_id IN (${keyed.map(() => '?').join(',')}) ORDER BY date`,
      keyed.map((m) => m.messageId),
    );
    if (!rows.length) return list;
    const by = new Map<string, Receipt[]>();
    for (const r of rows) {
      const k = `${r['account_id']}\n${r['receipt_for']}`;
      const arr = by.get(k) ?? [];
      arr.push({ kind: r['receipt_kind'] as ReceiptKind, by: (r['receipt_by'] as string | null) ?? '', date: r['date'] as string });
      by.set(k, arr);
    }
    for (const m of keyed) {
      const r = by.get(`${m.accountId}\n${m.messageId}`);
      if (r) m.receipts = r;
    }
    return list;
  }

  /** Remember that the user unsubscribed from a sender; replaces what was known about it. */
  saveUnsubscribed(accountId: string, address: string, u: Pick<UnsubscribeStatus, 'method' | 'detail'> & { state: 'done' | 'pending'; target: string }): void {
    this.db.run('INSERT OR REPLACE INTO unsubscribes (account_id, address, at, method, state, target, detail) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      accountId,
      address.toLowerCase(),
      new Date().toISOString(),
      u.method,
      u.state,
      u.target,
      u.detail,
    ]);
    this.db.run(`DELETE FROM sync_tombstones WHERE kind = 'unsubscribe' AND uid = ?`, [`${accountId}|${address.toLowerCase()}`]);
  }

  /** The user finished it on the sender's page. */
  finishUnsubscribed(accountId: string, address: string): void {
    this.db.run("UPDATE unsubscribes SET state = 'done', at = ? WHERE account_id = ? AND address = ?", [new Date().toISOString(), accountId, address.toLowerCase()]);
  }

  /**
   * A message went to these addresses: an unsubscribe waiting to be sent to one of them is done.
   * Returns whether there was one.
   */
  finishUnsubscribedByMail(accountId: string, to: string[]): boolean {
    if (!to.length) return false;
    const r = this.db.run(
      `UPDATE unsubscribes SET state = 'done', at = ? WHERE account_id = ? AND method = 'mail' AND state = 'pending' AND target IN (${to.map(() => '?').join(',')})`,
      [new Date().toISOString(), accountId, ...to.map((a) => a.toLowerCase())],
    );
    return Number(r.changes) > 0;
  }

  /** Forget it here; a tombstone makes the other computers forget it too. */
  forgetUnsubscribed(accountId: string, address: string): void {
    this.syncUnsubscribed(accountId, { address: address.toLowerCase(), updatedAt: new Date().toISOString(), deleted: true });
  }

  /** Every unsubscribe known here and every forgotten one, for sharing between computers. */
  listUnsubscribed(): (UnsubscribeRecord & { accountId: string })[] {
    const live = this.db.all('SELECT * FROM unsubscribes ORDER BY account_id, address').map((r) => ({
      accountId: r['account_id'] as string,
      address: r['address'] as string,
      updatedAt: r['at'] as string,
      method: r['method'] as UnsubscribeStatus['method'],
      state: r['state'] as 'done' | 'pending',
      target: r['target'] as string,
      detail: r['detail'] as string,
    }));
    const gone = this.db.all("SELECT uid, deleted_at FROM sync_tombstones WHERE kind = 'unsubscribe' ORDER BY uid").map((r) => {
      const [accountId, address] = (r['uid'] as string).split(/\|(.*)/s) as [string, string];
      return { accountId, address, updatedAt: r['deleted_at'] as string, deleted: true as const };
    });
    return [...live, ...gone];
  }

  /** Store a record as it is, with its own time: one made on another computer, or a deletion. */
  syncUnsubscribed(accountId: string, u: UnsubscribeRecord): void {
    const uid = `${accountId}|${u.address}`;
    this.db.transaction(() => {
      if (u.deleted) {
        this.db.run('DELETE FROM unsubscribes WHERE account_id = ? AND address = ?', [accountId, u.address]);
        this.db.run("INSERT OR REPLACE INTO sync_tombstones (kind, uid, deleted_at) VALUES ('unsubscribe', ?, ?)", [uid, u.updatedAt]);
        return;
      }
      this.db.run('INSERT OR REPLACE INTO unsubscribes (account_id, address, at, method, state, target, detail) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        accountId,
        u.address,
        u.updatedAt,
        u.method,
        u.state,
        u.target,
        u.detail,
      ]);
      this.db.run("DELETE FROM sync_tombstones WHERE kind = 'unsubscribe' AND uid = ?", [uid]);
    });
  }

  /**
   * Fill in what became of unsubscribing from the senders of these newsletters. Only messages with an
   * unsubscribe link count as proof that it did not work: order confirmations and the like may go on.
   */
  withUnsubscribed<T extends MessageSummary>(list: T[]): T[] {
    if (!list.some((m) => m.unsubscribe)) return list;
    const known = new Map<string, UnsubscribeStatus>();
    for (const r of this.db.all('SELECT * FROM unsubscribes')) {
      known.set(`${r['account_id']}\n${r['address']}`, {
        at: r['at'] as string,
        method: r['method'] as UnsubscribeStatus['method'],
        state: r['state'] as UnsubscribeStatus['state'],
        detail: r['detail'] as string,
      });
    }
    if (!known.size) return list;
    const checked = new Set<string>();
    for (const m of list) {
      if (!m.unsubscribe || !m.from) continue;
      const address = m.from.address.toLowerCase();
      const key = `${m.accountId}\n${address}`;
      const u = known.get(key);
      if (!u) continue;
      if (u.state === 'done' && !checked.has(key)) {
        const since = new Date(Date.parse(u.at) + UNSUBSCRIBE_GRACE_DAYS * 86_400_000).toISOString();
        const last = this.db.get<{ d: string | null }>(
          "SELECT MAX(date) AS d FROM messages WHERE account_id = ? AND date > ? AND lower(from_addr) = ? AND unsubscribe_json LIKE '{\"%'",
          [m.accountId, since, address],
        )?.d;
        if (last) {
          u.state = 'still';
          u.lastAt = last;
        }
      }
      checked.add(key);
      m.unsubscribed = u;
    }
    return list;
  }

  /** The unsubscribe header read later from the server (for mail downloaded before it was looked at). */
  setUnsubscribe(id: number, u: Unsubscribe): void {
    this.db.run('UPDATE messages SET unsubscribe_json = ? WHERE id = ?', [JSON.stringify(u), id]);
  }

  getSummary(id: number): MessageSummary | undefined {
    const r = this.db.get(`${this.summarySelect} WHERE m.id = ?`, [id]);
    return r ? this.withUnsubscribed(this.withReceipts([this.rowToSummary(r)]))[0] : undefined;
  }

  /** Internal location info used by the sync engine to act on the server. */
  getLocation(id: number): { accountId: string; folderId: number; folderPath: string; uid: number } | undefined {
    const r = this.db.get(
      'SELECT m.account_id, m.folder_id, m.uid, f.path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?',
      [id],
    );
    if (!r) return undefined;
    return {
      accountId: r['account_id'] as string,
      folderId: r['folder_id'] as number,
      folderPath: r['path'] as string,
      uid: r['uid'] as number,
    };
  }

  getDetail(id: number): MessageDetail | undefined {
    const s = this.getSummary(id);
    if (!s) return undefined;
    const r = this.db.get(
      'SELECT bcc_json, reply_to_json, in_reply_to, references_json, body_text, body_html, body_fetched FROM messages WHERE id = ?',
      [id],
    )!;
    const attachments = this.db
      .all('SELECT * FROM attachments WHERE message_id = ? ORDER BY id', [id])
      .map<AttachmentInfo>((a) => ({
        id: a['id'] as number,
        filename: a['filename'] as string,
        contentType: a['content_type'] as string,
        size: a['size'] as number,
        partId: a['part_id'] as string,
        inline: !!a['inline'],
        contentId: (a['content_id'] as string | null) ?? null,
      }));
    return {
      ...s,
      bcc: json(r['bcc_json'], []),
      replyTo: json(r['reply_to_json'], []),
      inReplyTo: (r['in_reply_to'] as string | null) ?? null,
      references: json(r['references_json'], []),
      text: (r['body_text'] as string | null) ?? '',
      html: (r['body_html'] as string | null) ?? null,
      attachments,
      bodyAvailable: !!r['body_fetched'],
    };
  }

  getAttachment(id: number): (AttachmentInfo & { messageId: number }) | undefined {
    const a = this.db.get('SELECT * FROM attachments WHERE id = ?', [id]);
    if (!a) return undefined;
    return {
      id: a['id'] as number,
      messageId: a['message_id'] as number,
      filename: a['filename'] as string,
      contentType: a['content_type'] as string,
      size: a['size'] as number,
      partId: a['part_id'] as string,
      inline: !!a['inline'],
      contentId: (a['content_id'] as string | null) ?? null,
    };
  }

  /** Ids of messages whose body was not downloaded yet (too big, or new since the last body pass). */
  missingBodies(folderId: number, maxBytes: number, limit: number): { id: number; uid: number }[] {
    return this.db.all<{ id: number; uid: number }>(
      'SELECT id, uid FROM messages WHERE folder_id = ? AND body_fetched = 0 AND size <= ? ORDER BY uid DESC LIMIT ?',
      [folderId, maxBytes, limit],
    );
  }

  search(q: SearchQuery): SearchResult {
    const where: string[] = [];
    const p: unknown[] = [];
    if (q.accountId) {
      where.push('m.account_id = ?');
      p.push(q.accountId);
    }
    if (q.folder) {
      where.push('(f.path = ? OR f.special_use = ?)');
      p.push(q.folder, q.folder.toLowerCase());
    }
    if (q.text) {
      const fq = ftsQuery(q.text);
      if (fq) {
        where.push('m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)');
        p.push(fq);
      }
    }
    if (q.from) {
      where.push('(m.from_addr LIKE ? OR m.from_name LIKE ?)');
      p.push(`%${q.from}%`, `%${q.from}%`);
    }
    if (q.to) {
      where.push('(m.to_json LIKE ? OR m.cc_json LIKE ?)');
      p.push(`%${q.to}%`, `%${q.to}%`);
    }
    if (q.subject) {
      where.push('m.subject LIKE ?');
      p.push(`%${q.subject}%`);
    }
    if (q.since) {
      where.push('m.date >= ?');
      p.push(new Date(q.since).toISOString());
    }
    if (q.before) {
      where.push('m.date < ?');
      p.push(new Date(q.before).toISOString());
    }
    if (q.unread !== undefined) {
      where.push('m.seen = ?');
      p.push(q.unread ? 0 : 1);
    }
    if (q.flagged !== undefined) {
      where.push('m.flagged = ?');
      p.push(q.flagged);
    }
    if (q.hasAttachment !== undefined) {
      where.push('m.has_attachments = ?');
      p.push(q.hasAttachment);
    }
    if (q.keyword) {
      where.push('EXISTS (SELECT 1 FROM json_each(m.keywords_json) k WHERE k.value = ?)');
      p.push(q.keyword);
    }
    if (q.threadId) {
      where.push('m.thread_id = ?');
      p.push(q.threadId);
    }
    where.push('m.receipt_for IS NULL');
    const w = `WHERE ${where.join(' AND ')}`;
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 500);
    const offset = Math.max(q.offset ?? 0, 0);
    const order = q.order === 'oldest' ? 'ASC' : 'DESC';
    const total = Number(
      this.db.get(`SELECT COUNT(*) AS c FROM messages m JOIN folders f ON f.id = m.folder_id ${w}`, p)?.['c'] ?? 0,
    );
    // Text keys read naturally A–Z, so "newest" (the default) means ascending for them.
    const text = order === 'DESC' ? 'ASC' : 'DESC';
    const by =
      q.sort === 'from'
        ? `COALESCE(NULLIF(TRIM(m.from_name), ''), m.from_addr, '') COLLATE NOCASE ${text}, m.date DESC`
        : q.sort === 'subject'
          ? `LTRIM(COALESCE(m.subject, '')) COLLATE NOCASE ${text}, m.date DESC`
          : q.sort === 'size'
            ? `m.size ${order}, m.date DESC`
            : `m.date ${order}`;
    const rows = this.db.all(`${this.summarySelect} ${w} ORDER BY ${by}, m.id ${order} LIMIT ? OFFSET ?`, [
      ...p,
      limit,
      offset,
    ]);
    return { total, messages: this.withUnsubscribed(this.withReceipts(rows.map((r) => this.rowToSummary(r)))) };
  }

  /** Every tag in use, with how many messages carry it and how many of those are unread. */
  listTags(accountId?: string): { name: string; count: number; unread: number }[] {
    const rows = this.db.all(
      `SELECT k.value AS name, COUNT(*) AS count, SUM(1 - m.seen) AS unread
         FROM messages m JOIN folders f ON f.id = m.folder_id, json_each(m.keywords_json) k
        WHERE m.receipt_for IS NULL ${accountId ? 'AND f.account_id = ?' : ''}
        GROUP BY k.value ORDER BY k.value COLLATE NOCASE`,
      accountId ? [accountId] : [],
    );
    return rows
      .map((r) => ({ name: String(r['name']), count: Number(r['count']), unread: Number(r['unread'] ?? 0) }))
      .filter((t) => !isHiddenTag(t.name));
  }

  // ----------------------------------------------------------------- changes

  recordChange(kind: ChangeKind, accountId: string | null, entityId: string | number, data: Record<string, unknown> = {}): Change {
    const ts = new Date().toISOString();
    const r = this.db.run('INSERT INTO changes (ts, account_id, kind, entity_id, data_json) VALUES (?, ?, ?, ?, ?)', [
      ts,
      accountId,
      kind,
      String(entityId),
      data,
    ]);
    return { seq: r.lastInsertRowid, ts, accountId, kind, entityId: String(entityId), data };
  }

  changesSince(seq: number, opts: { accountId?: string; limit?: number } = {}): { cursor: number; changes: Change[] } {
    const limit = Math.min(opts.limit ?? 200, 1000);
    const rows = this.db.all(
      `SELECT * FROM changes WHERE seq > ? ${opts.accountId ? 'AND account_id = ?' : ''} ORDER BY seq LIMIT ?`,
      opts.accountId ? [seq, opts.accountId, limit] : [seq, limit],
    );
    const changes = rows.map<Change>((r) => ({
      seq: r['seq'] as number,
      ts: r['ts'] as string,
      accountId: (r['account_id'] as string | null) ?? null,
      kind: r['kind'] as ChangeKind,
      entityId: r['entity_id'] as string,
      data: json(r['data_json'], {}),
    }));
    const last = changes.at(-1)?.seq;
    const cursor = last ?? Number(this.db.get('SELECT MAX(seq) AS s FROM changes')?.['s'] ?? 0);
    return { cursor: Math.max(cursor, seq), changes };
  }
}
