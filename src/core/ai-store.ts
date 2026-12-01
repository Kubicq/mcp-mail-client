import type { Database, Row } from './db/database.js';
import type { Address } from './types.js';

const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export type Actor = 'ai' | 'user';
export type AuditStatus = 'ok' | 'denied' | 'error' | 'pending';

export interface AuditEntry {
  id: number;
  ts: string;
  actor: Actor;
  client: string;
  action: string;
  accountId: string | null;
  args: Record<string, unknown>;
  result: unknown;
  status: AuditStatus;
  undoable: boolean;
  undoneAt: string | null;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'sent' | 'failed' | 'cancelled';

export interface Approval {
  id: number;
  createdAt: string;
  accountId: string;
  client: string;
  kind: 'send';
  payload: Record<string, unknown>;
  reason: string;
  status: ApprovalStatus;
  decidedAt: string | null;
  result: unknown;
}

/** Id of a note in sync_tombstones. */
export const noteUid = (accountId: string, scope: string, key: string) => `${accountId}|${scope}|${key}`;

export type Priority = 'urgent' | 'high' | 'normal' | 'low';

export interface Annotation {
  accountId: string;
  scope: 'message' | 'thread';
  key: string;
  summary: string | null;
  priority: Priority | null;
  category: string | null;
  todo: string | null;
  notes: string | null;
  labels: string[];
  remindAt: string | null;
  /** When the todo was ticked off; null = still open. */
  todoDoneAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

export type AnnotationPatch = Partial<Pick<Annotation, 'summary' | 'priority' | 'category' | 'todo' | 'notes' | 'labels' | 'remindAt' | 'todoDoneAt'>>;

/** Fields of a note as shared between computers. */
export type AnnotationData = Pick<Annotation, 'summary' | 'priority' | 'category' | 'todo' | 'notes' | 'labels' | 'remindAt' | 'todoDoneAt'>;

export interface Contact {
  address: string;
  name: string;
  received: number;
  sent: number;
  lastContact: string;
}

export interface ThreadState {
  threadId: string;
  accountId: string;
  subject: string;
  lastMessageId: number;
  lastFrom: Address | null;
  lastDate: string;
  messages: number;
}

/** Persistence for the AI layer: audit log, approval queue, annotations and derived views. */
export class AiStore {
  constructor(private db: Database) {}

  // ------------------------------------------------------------------ audit

  addAudit(e: {
    actor: Actor;
    client: string;
    action: string;
    accountId: string | null;
    args: unknown;
    result?: unknown;
    status: AuditStatus;
    undo?: unknown;
  }): number {
    return this.db.run(
      `INSERT INTO audit_log (ts, actor, client, action, account_id, args_json, result_json, status, undo_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        new Date().toISOString(),
        e.actor,
        e.client,
        e.action,
        e.accountId,
        JSON.stringify(e.args ?? {}),
        JSON.stringify(e.result ?? {}),
        e.status,
        e.undo === undefined ? null : JSON.stringify(e.undo),
      ],
    ).lastInsertRowid;
  }

  private rowToAudit(r: Row): AuditEntry {
    return {
      id: r['id'] as number,
      ts: r['ts'] as string,
      actor: r['actor'] as Actor,
      client: r['client'] as string,
      action: r['action'] as string,
      accountId: (r['account_id'] as string | null) ?? null,
      args: json(r['args_json'], {}),
      result: json(r['result_json'], {}),
      status: r['status'] as AuditStatus,
      undoable: r['undo_json'] != null && r['undone_at'] == null,
      undoneAt: (r['undone_at'] as string | null) ?? null,
    };
  }

  listAudit(opts: { limit?: number; actor?: Actor; accountId?: string; beforeId?: number } = {}): AuditEntry[] {
    const where: string[] = [];
    const p: unknown[] = [];
    if (opts.actor) {
      where.push('actor = ?');
      p.push(opts.actor);
    }
    if (opts.accountId) {
      where.push('account_id = ?');
      p.push(opts.accountId);
    }
    if (opts.beforeId) {
      where.push('id < ?');
      p.push(opts.beforeId);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db
      .all(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ?`, [...p, Math.min(opts.limit ?? 50, 500)])
      .map((r) => this.rowToAudit(r));
  }

  getAudit(id: number): (AuditEntry & { undo: unknown }) | undefined {
    const r = this.db.get('SELECT * FROM audit_log WHERE id = ?', [id]);
    return r ? { ...this.rowToAudit(r), undo: json(r['undo_json'], null) } : undefined;
  }

  markUndone(id: number): void {
    this.db.run('UPDATE audit_log SET undone_at = ? WHERE id = ?', [new Date().toISOString(), id]);
  }

  // -------------------------------------------------------------- approvals

  addApproval(a: { accountId: string; client: string; payload: unknown; reason: string }): number {
    return this.db.run(
      `INSERT INTO approvals (created_at, account_id, client, kind, payload_json, reason, status) VALUES (?, ?, ?, 'send', ?, ?, 'pending')`,
      [new Date().toISOString(), a.accountId, a.client, JSON.stringify(a.payload), a.reason],
    ).lastInsertRowid;
  }

  private rowToApproval(r: Row): Approval {
    return {
      id: r['id'] as number,
      createdAt: r['created_at'] as string,
      accountId: r['account_id'] as string,
      client: r['client'] as string,
      kind: 'send',
      payload: json(r['payload_json'], {}),
      reason: r['reason'] as string,
      status: r['status'] as ApprovalStatus,
      decidedAt: (r['decided_at'] as string | null) ?? null,
      result: json(r['result_json'], null),
    };
  }

  getApproval(id: number): Approval | undefined {
    const r = this.db.get('SELECT * FROM approvals WHERE id = ?', [id]);
    return r ? this.rowToApproval(r) : undefined;
  }

  listApprovals(status?: ApprovalStatus, limit = 50): Approval[] {
    const rows = status
      ? this.db.all('SELECT * FROM approvals WHERE status = ? ORDER BY id DESC LIMIT ?', [status, limit])
      : this.db.all('SELECT * FROM approvals ORDER BY id DESC LIMIT ?', [limit]);
    return rows.map((r) => this.rowToApproval(r));
  }

  setApprovalStatus(id: number, status: ApprovalStatus, result?: unknown): void {
    this.db.run('UPDATE approvals SET status = ?, decided_at = ?, result_json = ? WHERE id = ?', [
      status,
      new Date().toISOString(),
      result === undefined ? null : JSON.stringify(result),
      id,
    ]);
  }

  // ------------------------------------------------------------ annotations

  private rowToAnnotation(r: Row): Annotation {
    return {
      accountId: r['account_id'] as string,
      scope: r['scope'] as 'message' | 'thread',
      key: r['key'] as string,
      summary: (r['summary'] as string | null) ?? null,
      priority: (r['priority'] as Priority | null) ?? null,
      category: (r['category'] as string | null) ?? null,
      todo: (r['todo'] as string | null) ?? null,
      notes: (r['notes'] as string | null) ?? null,
      labels: json(r['labels_json'], []),
      remindAt: (r['remind_at'] as string | null) ?? null,
      todoDoneAt: (r['todo_done_at'] as string | null) ?? null,
      updatedAt: r['updated_at'] as string,
      updatedBy: r['updated_by'] as string,
    };
  }

  getAnnotation(accountId: string, scope: 'message' | 'thread', key: string): Annotation | undefined {
    const r = this.db.get('SELECT * FROM annotations WHERE account_id = ? AND scope = ? AND key = ?', [accountId, scope, key]);
    return r ? this.rowToAnnotation(r) : undefined;
  }

  /** Merge a patch into the annotation. `null` clears a field. Returns the previous state (for undo). */
  setAnnotation(accountId: string, scope: 'message' | 'thread', key: string, patch: AnnotationPatch, by: string) {
    const prev = this.getAnnotation(accountId, scope, key);
    const next = {
      summary: null,
      priority: null,
      category: null,
      todo: null,
      notes: null,
      labels: [] as string[],
      remindAt: null,
      todoDoneAt: null,
      ...(prev ?? {}),
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    } as Annotation;
    // A new todo text is a new, open todo.
    if (patch.todo !== undefined && patch.todo !== prev?.todo && patch.todoDoneAt === undefined) next.todoDoneAt = null;
    if (!next.todo) next.todoDoneAt = null;
    this.write(accountId, scope, key, next, new Date().toISOString(), by, prev);
    return { previous: prev ?? null, current: this.getAnnotation(accountId, scope, key) ?? null };
  }

  /** Store a note as given (also with another computer's time of change); an empty note is deleted. */
  private write(accountId: string, scope: 'message' | 'thread', key: string, next: AnnotationData, updatedAt: string, by: string, prev?: Annotation) {
    const empty = !next.summary && !next.priority && !next.category && !next.todo && !next.notes && !next.labels?.length && !next.remindAt;
    if (empty) {
      this.db.run('DELETE FROM annotations WHERE account_id = ? AND scope = ? AND key = ?', [accountId, scope, key]);
      if (prev) this.db.run(`INSERT OR REPLACE INTO sync_tombstones (kind, uid, deleted_at) VALUES ('note', ?, ?)`, [noteUid(accountId, scope, key), updatedAt]);
    } else {
      const remindAt = next.remindAt ? new Date(next.remindAt).toISOString() : null;
      // A changed reminder time is a new reminder: it may be shown again.
      const reminded = prev && prev.remindAt === remindAt ? (this.db.get('SELECT reminded_at FROM annotations WHERE account_id = ? AND scope = ? AND key = ?', [accountId, scope, key])?.['reminded_at'] ?? null) : null;
      this.db.run(
        `INSERT INTO annotations (account_id, scope, key, summary, priority, category, todo, notes, labels_json, remind_at, updated_at, updated_by, todo_done_at, reminded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, scope, key) DO UPDATE SET summary = excluded.summary, priority = excluded.priority,
           category = excluded.category, todo = excluded.todo, notes = excluded.notes, labels_json = excluded.labels_json,
           remind_at = excluded.remind_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by,
           todo_done_at = excluded.todo_done_at, reminded_at = excluded.reminded_at`,
        [
          accountId,
          scope,
          key,
          next.summary,
          next.priority,
          next.category,
          next.todo,
          next.notes,
          JSON.stringify(next.labels ?? []),
          remindAt,
          updatedAt,
          by,
          next.todoDoneAt ?? null,
          reminded as string | null,
        ],
      );
      this.db.run(`DELETE FROM sync_tombstones WHERE kind = 'note' AND uid = ?`, [noteUid(accountId, scope, key)]);
    }
  }

  /** A note as another computer has it (synchronization); keeps its time of change. */
  syncPutAnnotation(accountId: string, scope: 'message' | 'thread', key: string, data: AnnotationData, updatedAt: string, by: string): void {
    this.write(accountId, scope, key, data, updatedAt, by, this.getAnnotation(accountId, scope, key));
  }

  /** A note deleted on another computer. */
  syncDeleteAnnotation(accountId: string, scope: 'message' | 'thread', key: string, deletedAt: string): void {
    this.db.run('DELETE FROM annotations WHERE account_id = ? AND scope = ? AND key = ?', [accountId, scope, key]);
    this.db.run(`INSERT OR REPLACE INTO sync_tombstones (kind, uid, deleted_at) VALUES ('note', ?, ?)`, [noteUid(accountId, scope, key), deletedAt]);
  }

  /** Every note (synchronization). */
  allAnnotations(): Annotation[] {
    return this.db.all('SELECT * FROM annotations').map((r) => this.rowToAnnotation(r));
  }

  /** Reminders whose time has come and that this computer has not shown yet. */
  dueReminders(now = new Date().toISOString()): Annotation[] {
    return this.db
      .all(`SELECT * FROM annotations WHERE remind_at IS NOT NULL AND remind_at <= ? AND reminded_at IS NULL ORDER BY remind_at`, [now])
      .map((r) => this.rowToAnnotation(r));
  }

  markReminded(accountId: string, scope: 'message' | 'thread', key: string, at = new Date().toISOString()): void {
    this.db.run('UPDATE annotations SET reminded_at = ? WHERE account_id = ? AND scope = ? AND key = ?', [at, accountId, scope, key]);
  }

  /** Restore an annotation to an exact earlier state (used by undo). */
  restoreAnnotation(accountId: string, scope: 'message' | 'thread', key: string, state: Annotation | null) {
    this.db.run('DELETE FROM annotations WHERE account_id = ? AND scope = ? AND key = ?', [accountId, scope, key]);
    if (state) this.setAnnotation(accountId, scope, key, state, state.updatedBy);
  }

  listAnnotations(f: {
    accountId?: string;
    priority?: Priority;
    category?: string;
    label?: string;
    hasTodo?: boolean;
    remindBefore?: string;
    limit?: number;
  }): Annotation[] {
    const where: string[] = [];
    const p: unknown[] = [];
    if (f.accountId) where.push('account_id = ?'), p.push(f.accountId);
    if (f.priority) where.push('priority = ?'), p.push(f.priority);
    if (f.category) where.push('category = ?'), p.push(f.category);
    if (f.label) where.push('EXISTS (SELECT 1 FROM json_each(labels_json) l WHERE l.value = ?)'), p.push(f.label);
    if (f.hasTodo) where.push("todo IS NOT NULL AND todo != '' AND todo_done_at IS NULL");
    if (f.remindBefore) where.push('remind_at IS NOT NULL AND remind_at <= ?'), p.push(new Date(f.remindBefore).toISOString());
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db
      .all(`SELECT * FROM annotations ${w} ORDER BY COALESCE(remind_at, updated_at) DESC LIMIT ?`, [...p, Math.min(f.limit ?? 100, 500)])
      .map((r) => this.rowToAnnotation(r));
  }

  // ---------------------------------------------------------- derived views

  /** People you correspond with, from message headers. */
  contacts(q: { query?: string; accountId?: string; limit?: number }): Contact[] {
    const like = q.query ? `%${q.query.toLowerCase()}%` : null;
    const acc = q.accountId ?? null;
    return this.db.all<Contact>(
      `WITH me AS (SELECT id, email FROM accounts),
       inbound AS (
         SELECT m.from_addr AS address, m.from_name AS name, m.date, 1 AS r, 0 AS s
         FROM messages m JOIN me ON me.id = m.account_id
         WHERE m.from_addr != '' AND m.from_addr != me.email AND (:acc IS NULL OR m.account_id = :acc)
       ),
       outbound AS (
         SELECT LOWER(json_extract(t.value, '$.address')) AS address, json_extract(t.value, '$.name') AS name, m.date, 0 AS r, 1 AS s
         FROM messages m JOIN me ON me.id = m.account_id, json_each(m.to_json) t
         WHERE m.from_addr = me.email AND (:acc IS NULL OR m.account_id = :acc)
       ),
       allc AS (SELECT * FROM inbound UNION ALL SELECT * FROM outbound)
       SELECT address, MAX(name) AS name, SUM(r) AS received, SUM(s) AS sent, MAX(date) AS lastContact
       FROM allc
       WHERE (:like IS NULL OR LOWER(address) LIKE :like OR LOWER(name) LIKE :like)
       GROUP BY address
       ORDER BY (SUM(s) * 3 + SUM(r)) DESC, lastContact DESC
       LIMIT :limit`,
      { acc, like, limit: Math.min(q.limit ?? 20, 200) },
    );
  }

  /**
   * Thread states: the latest message per thread (excluding Trash/Junk/Drafts).
   * `lastFromMe` decides between "needs my reply" and "waiting for their reply".
   */
  threadStates(f: { accountId?: string; lastFromMe: boolean; olderThan?: string; newerThan?: string; limit?: number }): ThreadState[] {
    const rows = this.db.all(
      `WITH visible AS (
         SELECT m.* FROM messages m JOIN folders fo ON fo.id = m.folder_id
         WHERE COALESCE(fo.special_use, '') NOT IN ('trash', 'junk', 'drafts')
           AND (:acc IS NULL OR m.account_id = :acc)
       ),
       ranked AS (
         SELECT v.*, ROW_NUMBER() OVER (PARTITION BY v.account_id, v.thread_id ORDER BY v.date DESC, v.id DESC) AS rn,
                COUNT(*) OVER (PARTITION BY v.account_id, v.thread_id) AS cnt
         FROM visible v
       )
       SELECT r.* FROM ranked r JOIN accounts a ON a.id = r.account_id
       WHERE r.rn = 1
         AND (CASE WHEN r.from_addr = a.email THEN 1 ELSE 0 END) = :fromMe
         AND (:fromMe = 1 OR r.answered = 0)
         AND (:older IS NULL OR r.date < :older)
         AND (:newer IS NULL OR r.date >= :newer)
       ORDER BY r.date DESC
       LIMIT :limit`,
      {
        acc: f.accountId ?? null,
        fromMe: f.lastFromMe ? 1 : 0,
        older: f.olderThan ? new Date(f.olderThan).toISOString() : null,
        newer: f.newerThan ? new Date(f.newerThan).toISOString() : null,
        limit: Math.min(f.limit ?? 50, 500),
      },
    );
    return rows.map((r) => ({
      threadId: r['thread_id'] as string,
      accountId: r['account_id'] as string,
      subject: r['subject'] as string,
      lastMessageId: r['id'] as number,
      lastFrom: r['from_addr'] ? { name: r['from_name'] as string, address: r['from_addr'] as string } : null,
      lastDate: r['date'] as string,
      messages: Number(r['cnt']),
    }));
  }

  overview(accountId?: string) {
    const acc = accountId ?? null;
    const folders = this.db.all(
      `SELECT f.account_id AS accountId, f.path, f.special_use AS specialUse,
         COUNT(m.id) AS total, SUM(CASE WHEN m.seen = 0 THEN 1 ELSE 0 END) AS unread,
         SUM(m.flagged) AS flagged
       FROM folders f LEFT JOIN messages m ON m.folder_id = f.id
       WHERE (:acc IS NULL OR f.account_id = :acc)
       GROUP BY f.id HAVING total > 0 OR f.special_use IS NOT NULL
       ORDER BY f.account_id, (f.special_use = 'inbox') DESC, f.path`,
      { acc },
    );
    const topUnreadSenders = this.db.all(
      `SELECT m.from_addr AS address, MAX(m.from_name) AS name, COUNT(*) AS unread
       FROM messages m JOIN folders f ON f.id = m.folder_id
       WHERE m.seen = 0 AND f.special_use = 'inbox' AND (:acc IS NULL OR m.account_id = :acc)
       GROUP BY m.from_addr ORDER BY unread DESC LIMIT 10`,
      { acc },
    );
    return { folders, topUnreadSenders };
  }
}
