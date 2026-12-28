import { randomBytes } from 'node:crypto';
import type { Database, Row } from './db/database.js';
import type { Address } from './types.js';

/**
 * The user's playbook: guidelines the AI reads and follows (free text, Markdown) and mail rules the
 * app itself executes on new inbox mail. The app is the single source of truth; the AI may read
 * everything over MCP but can only *propose* changes, which wait for the user's approval.
 */

const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

const newUid = () => randomBytes(12).toString('hex');

// ------------------------------------------------------------------- types

export type GuidelineScope = 'global' | 'account' | 'contact';

export interface Guideline {
  id: number;
  /** Same on every computer (synchronization). */
  uid: string;
  title: string;
  /** Markdown text the AI follows. */
  body: string;
  scope: GuidelineScope;
  /** account id (scope "account"), or an e-mail address / "@domain" (scope "contact"); null for global. */
  scopeValue: string | null;
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export type GuidelineInput = Pick<Guideline, 'title' | 'body' | 'scope' | 'scopeValue'> & { enabled?: boolean };

export type RuleField = 'from' | 'to' | 'subject' | 'body' | 'has_attachment';
export type RuleOp = 'contains' | 'not_contains' | 'equals' | 'ends_with' | 'is';

export interface RuleCondition {
  field: RuleField;
  op: RuleOp;
  /** For has_attachment: "yes" / "no". */
  value: string;
}

export type RuleAction =
  | { type: 'move'; folder: string }
  | { type: 'mark_read' }
  | { type: 'flag' }
  | { type: 'tag'; tag: string }
  /**
   * Save the message's attachments into a folder on this computer's disk (e.g. P:\Faktury). Only on
   * computers where that folder exists (rules are shared by every computer); `ext` limits the files
   * by extension ("pdf", "pdf, xml"); empty = every attachment except programs and scripts.
   */
  | { type: 'save_attachments'; folder: string; ext?: string };

/** Attachment types a rule never writes to disk, whatever `ext` says: programs and scripts. */
export const UNSAFE_EXT = new Set(
  'exe com scr pif bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta msi msp lnk dll cpl jar reg inf sys appx msix'.split(' '),
);

/** Extensions from a save_attachments action ("pdf, .XML" → ["pdf", "xml"]); empty = any. */
export const extList = (ext: string | undefined) =>
  (ext ?? '')
    .split(/[\s,;]+/)
    .map((e) => e.replace(/^\*?\./, '').trim().toLowerCase())
    .filter(Boolean);

export interface Rule {
  id: number;
  /** Same on every computer (synchronization). */
  uid: string;
  name: string;
  /** null = all accounts */
  accountId: string | null;
  enabled: boolean;
  match: 'all' | 'any';
  conditions: RuleCondition[];
  actions: RuleAction[];
  /** Do not evaluate further rules for a message this rule matched. */
  stop: boolean;
  hits: number;
  lastHitAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export type RuleInput = Pick<Rule, 'name' | 'accountId' | 'match' | 'conditions' | 'actions'> & { enabled?: boolean; stop?: boolean };

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'failed';

export interface Proposal {
  id: number;
  createdAt: string;
  client: string;
  kind: 'guideline' | 'rule';
  op: 'create' | 'update' | 'delete';
  targetId: number | null;
  /** New values (create/update); empty for delete. */
  payload: Record<string, unknown>;
  /** Entity as it was when proposed (update/delete), for the diff. */
  before: Record<string, unknown> | null;
  reason: string;
  status: ProposalStatus;
  decidedAt: string | null;
  result: unknown;
}

export interface HistoryEntry {
  id: number;
  kind: 'guideline' | 'rule';
  entityId: number;
  version: number;
  snapshot: Guideline | Rule | null;
  changedAt: string;
  changedBy: string;
}

/** What a rule is matched against. */
export interface MatchableMessage {
  from: Address | null;
  to: Address[];
  cc: Address[];
  subject: string;
  text: string;
  hasAttachments: boolean;
}

// -------------------------------------------------------------- validation

const FIELDS: RuleField[] = ['from', 'to', 'subject', 'body', 'has_attachment'];
const OPS: RuleOp[] = ['contains', 'not_contains', 'equals', 'ends_with', 'is'];
const SCOPES: GuidelineScope[] = ['global', 'account', 'contact'];

export function validateGuideline(g: Partial<GuidelineInput>, partial = false): string[] {
  const err: string[] = [];
  if (!partial || g.title !== undefined) if (!g.title?.trim()) err.push('title is required');
  if (g.title && g.title.length > 200) err.push('title is too long (max 200)');
  if (g.body && g.body.length > 20_000) err.push('body is too long (max 20000 characters)');
  if (!partial || g.scope !== undefined) {
    if (!g.scope || !SCOPES.includes(g.scope)) err.push(`scope must be one of ${SCOPES.join(', ')}`);
    else if (g.scope !== 'global' && !g.scopeValue?.trim()) err.push(`scope "${g.scope}" needs scopeValue (${g.scope === 'account' ? 'account id' : 'e-mail or @domain'})`);
  }
  return err;
}

export function validateRule(r: Partial<RuleInput>, partial = false): string[] {
  const err: string[] = [];
  if (!partial || r.name !== undefined) if (!r.name?.trim()) err.push('name is required');
  if (r.match !== undefined && r.match !== 'all' && r.match !== 'any') err.push('match must be "all" or "any"');
  if (!partial || r.conditions !== undefined) {
    if (!Array.isArray(r.conditions) || !r.conditions.length) err.push('at least one condition is required');
    else
      r.conditions.forEach((c, i) => {
        if (!FIELDS.includes(c.field)) err.push(`condition ${i + 1}: field must be one of ${FIELDS.join(', ')}`);
        if (!OPS.includes(c.op)) err.push(`condition ${i + 1}: op must be one of ${OPS.join(', ')}`);
        if (c.field === 'has_attachment' ? !['yes', 'no'].includes(c.value) : !String(c.value ?? '').trim()) {
          err.push(`condition ${i + 1}: ${c.field === 'has_attachment' ? 'value must be "yes" or "no"' : 'value is required'}`);
        }
      });
  }
  if (!partial || r.actions !== undefined) {
    if (!Array.isArray(r.actions) || !r.actions.length) err.push('at least one action is required');
    else
      r.actions.forEach((a, i) => {
        // The action list is a closed whitelist on purpose: no forwarding, no permanent deletion.
        if (!['move', 'mark_read', 'flag', 'tag', 'save_attachments'].includes(a.type)) err.push(`action ${i + 1}: type must be move, mark_read, flag, tag or save_attachments`);
        if (a.type === 'save_attachments') {
          const f = a.folder?.trim() ?? '';
          // A full path on this computer: a drive (P:\…), a network share (\\server\…) or /…
          if (!/^([a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/.test(f)) err.push(`action ${i + 1}: save_attachments needs a full folder path, e.g. P:\\Faktury`);
          const bad = extList(a.ext).filter((e) => UNSAFE_EXT.has(e));
          if (bad.length) err.push(`action ${i + 1}: programs and scripts are never saved (${bad.join(', ')})`);
        }
        if (a.type === 'move' && !a.folder?.trim()) err.push(`action ${i + 1}: move needs folder`);
        if (a.type === 'tag' && !a.tag?.trim()) err.push(`action ${i + 1}: tag needs tag`);
      });
    if ((r.actions ?? []).filter((a) => a.type === 'move').length > 1) err.push('only one move action per rule');
  }
  return err;
}

// ----------------------------------------------------------------- matching

/** Case- and diacritics-insensitive form for comparisons. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

function fieldValues(m: MatchableMessage, field: RuleField): string[] {
  const addr = (a: Address) => [a.address, a.name].filter(Boolean).join(' ');
  switch (field) {
    case 'from':
      return m.from ? [addr(m.from)] : [];
    case 'to':
      return [...m.to, ...m.cc].map(addr);
    case 'subject':
      return [m.subject];
    case 'body':
      return [m.text];
    case 'has_attachment':
      return [m.hasAttachments ? 'yes' : 'no'];
  }
}

export function conditionMatches(m: MatchableMessage, c: RuleCondition): boolean {
  const want = fold(c.value);
  const values = fieldValues(m, c.field).map(fold);
  if (c.field === 'has_attachment') return values[0] === want;
  switch (c.op) {
    case 'contains':
      return values.some((v) => v.includes(want));
    case 'not_contains':
      return values.every((v) => !v.includes(want));
    case 'equals':
    case 'is':
      // For addresses "equals" compares the address part on its own as well.
      return values.some((v) => v === want || v.split(' ')[0] === want);
    case 'ends_with':
      return values.some((v) => v.split(' ')[0]!.endsWith(want) || v.endsWith(want));
  }
}

export function ruleMatches(rule: Pick<Rule, 'match' | 'conditions'>, m: MatchableMessage): boolean {
  if (!rule.conditions.length) return false;
  return rule.match === 'any' ? rule.conditions.some((c) => conditionMatches(m, c)) : rule.conditions.every((c) => conditionMatches(m, c));
}

/** Does a contact-scoped guideline ("jana@x.cz" or "@x.cz") apply to this address? */
export function contactMatches(scopeValue: string, address: string): boolean {
  const s = scopeValue.trim().toLowerCase();
  const a = address.trim().toLowerCase();
  return s.startsWith('@') ? a.endsWith(s) : a === s;
}

// -------------------------------------------------------------------- store

export class PlaybookStore {
  constructor(private db: Database) {}

  private history(kind: 'guideline' | 'rule', id: number, version: number, snapshot: unknown, by: string) {
    this.db.run('INSERT INTO playbook_history (kind, entity_id, version, snapshot_json, changed_at, changed_by) VALUES (?, ?, ?, ?, ?, ?)', [
      kind,
      id,
      version,
      snapshot === null ? null : JSON.stringify(snapshot),
      new Date().toISOString(),
      by,
    ]);
  }

  listHistory(kind: 'guideline' | 'rule', id: number): HistoryEntry[] {
    return this.db
      .all('SELECT * FROM playbook_history WHERE kind = ? AND entity_id = ? ORDER BY id DESC LIMIT 100', [kind, id])
      .map((r) => ({
        id: r['id'] as number,
        kind: r['kind'] as 'guideline' | 'rule',
        entityId: r['entity_id'] as number,
        version: r['version'] as number,
        snapshot: json(r['snapshot_json'], null),
        changedAt: r['changed_at'] as string,
        changedBy: r['changed_by'] as string,
      }));
  }

  // ------------------------------------------------------------ guidelines

  private rowToGuideline(r: Row): Guideline {
    return {
      id: r['id'] as number,
      uid: r['uid'] as string,
      title: r['title'] as string,
      body: r['body'] as string,
      scope: r['scope'] as GuidelineScope,
      scopeValue: (r['scope_value'] as string | null) ?? null,
      enabled: !!r['enabled'],
      version: r['version'] as number,
      createdAt: r['created_at'] as string,
      updatedAt: r['updated_at'] as string,
      updatedBy: r['updated_by'] as string,
    };
  }

  listGuidelines(opts: { enabledOnly?: boolean } = {}): Guideline[] {
    return this.db
      .all(`SELECT * FROM guidelines ${opts.enabledOnly ? 'WHERE enabled = 1' : ''} ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'account' THEN 1 ELSE 2 END, title`)
      .map((r) => this.rowToGuideline(r));
  }

  getGuideline(id: number): Guideline | undefined {
    const r = this.db.get('SELECT * FROM guidelines WHERE id = ?', [id]);
    return r ? this.rowToGuideline(r) : undefined;
  }

  createGuideline(input: GuidelineInput, by: string): Guideline {
    const err = validateGuideline(input);
    if (err.length) throw new Error(`Invalid guideline: ${err.join('; ')}`);
    const now = new Date().toISOString();
    const id = this.db.run(
      'INSERT INTO guidelines (uid, title, body, scope, scope_value, enabled, version, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
      [newUid(), input.title.trim(), input.body ?? '', input.scope, input.scope === 'global' ? null : (input.scopeValue?.trim() ?? null), input.enabled ?? true, now, now, by],
    ).lastInsertRowid;
    const g = this.getGuideline(id)!;
    this.history('guideline', id, 1, g, by);
    return g;
  }

  updateGuideline(id: number, patch: Partial<GuidelineInput>, by: string): Guideline {
    const cur = this.getGuideline(id);
    if (!cur) throw new Error(`Guideline ${id} not found`);
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Guideline;
    const err = validateGuideline(next);
    if (err.length) throw new Error(`Invalid guideline: ${err.join('; ')}`);
    this.db.run(
      'UPDATE guidelines SET title = ?, body = ?, scope = ?, scope_value = ?, enabled = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?',
      [next.title.trim(), next.body, next.scope, next.scope === 'global' ? null : next.scopeValue, next.enabled, new Date().toISOString(), by, id],
    );
    const g = this.getGuideline(id)!;
    this.history('guideline', id, g.version, g, by);
    return g;
  }

  deleteGuideline(id: number, by: string): void {
    const cur = this.getGuideline(id);
    if (!cur) throw new Error(`Guideline ${id} not found`);
    this.db.run('DELETE FROM guidelines WHERE id = ?', [id]);
    this.history('guideline', id, cur.version + 1, null, by);
    this.tombstone('guideline', cur.uid);
  }

  /** Enabled guidelines that apply to an account and/or a set of correspondent addresses. */
  applicableGuidelines(opts: { accountId?: string; addresses?: string[] }): Guideline[] {
    return this.listGuidelines({ enabledOnly: true }).filter((g) => {
      if (g.scope === 'global') return true;
      if (g.scope === 'account') return !!opts.accountId && g.scopeValue === opts.accountId;
      return (opts.addresses ?? []).some((a) => contactMatches(g.scopeValue ?? '', a));
    });
  }

  // ----------------------------------------------------------------- rules

  private rowToRule(r: Row): Rule {
    return {
      id: r['id'] as number,
      uid: r['uid'] as string,
      name: r['name'] as string,
      accountId: (r['account_id'] as string | null) ?? null,
      enabled: !!r['enabled'],
      match: r['match'] === 'any' ? 'any' : 'all',
      conditions: json(r['conditions_json'], []),
      actions: json(r['actions_json'], []),
      stop: !!r['stop'],
      hits: r['hits'] as number,
      lastHitAt: (r['last_hit_at'] as string | null) ?? null,
      version: r['version'] as number,
      createdAt: r['created_at'] as string,
      updatedAt: r['updated_at'] as string,
      updatedBy: r['updated_by'] as string,
    };
  }

  listRules(opts: { enabledOnly?: boolean; accountId?: string } = {}): Rule[] {
    const where: string[] = [];
    const p: unknown[] = [];
    if (opts.enabledOnly) where.push('enabled = 1');
    if (opts.accountId) {
      where.push('(account_id IS NULL OR account_id = ?)');
      p.push(opts.accountId);
    }
    return this.db.all(`SELECT * FROM rules ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id`, p).map((r) => this.rowToRule(r));
  }

  getRule(id: number): Rule | undefined {
    const r = this.db.get('SELECT * FROM rules WHERE id = ?', [id]);
    return r ? this.rowToRule(r) : undefined;
  }

  createRule(input: RuleInput, by: string): Rule {
    const err = validateRule(input);
    if (err.length) throw new Error(`Invalid rule: ${err.join('; ')}`);
    const now = new Date().toISOString();
    const id = this.db.run(
      `INSERT INTO rules (uid, name, account_id, enabled, match, conditions_json, actions_json, stop, version, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [newUid(), input.name.trim(), input.accountId ?? null, input.enabled ?? true, input.match ?? 'all', JSON.stringify(input.conditions), JSON.stringify(input.actions), input.stop ?? false, now, now, by],
    ).lastInsertRowid;
    const r = this.getRule(id)!;
    this.history('rule', id, 1, r, by);
    return r;
  }

  updateRule(id: number, patch: Partial<RuleInput>, by: string): Rule {
    const cur = this.getRule(id);
    if (!cur) throw new Error(`Rule ${id} not found`);
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Rule;
    const err = validateRule(next);
    if (err.length) throw new Error(`Invalid rule: ${err.join('; ')}`);
    this.db.run(
      `UPDATE rules SET name = ?, account_id = ?, enabled = ?, match = ?, conditions_json = ?, actions_json = ?, stop = ?,
         version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?`,
      [next.name.trim(), next.accountId, next.enabled, next.match, JSON.stringify(next.conditions), JSON.stringify(next.actions), next.stop, new Date().toISOString(), by, id],
    );
    const r = this.getRule(id)!;
    this.history('rule', id, r.version, r, by);
    return r;
  }

  deleteRule(id: number, by: string): void {
    const cur = this.getRule(id);
    if (!cur) throw new Error(`Rule ${id} not found`);
    this.db.run('DELETE FROM rules WHERE id = ?', [id]);
    this.history('rule', id, cur.version + 1, null, by);
    this.tombstone('rule', cur.uid);
  }

  recordHit(id: number, count = 1): void {
    this.db.run('UPDATE rules SET hits = hits + ?, last_hit_at = ? WHERE id = ?', [count, new Date().toISOString(), id]);
  }

  // ------------------------------------------------------------- proposals

  private rowToProposal(r: Row): Proposal {
    return {
      id: r['id'] as number,
      createdAt: r['created_at'] as string,
      client: r['client'] as string,
      kind: r['kind'] as 'guideline' | 'rule',
      op: r['op'] as 'create' | 'update' | 'delete',
      targetId: (r['target_id'] as number | null) ?? null,
      payload: json(r['payload_json'], {}),
      before: json(r['before_json'], null),
      reason: r['reason'] as string,
      status: r['status'] as ProposalStatus,
      decidedAt: (r['decided_at'] as string | null) ?? null,
      result: json(r['result_json'], null),
    };
  }

  /** Validate and queue a change proposed by the AI. Nothing is applied until the user approves it. */
  propose(p: { client: string; kind: 'guideline' | 'rule'; op: 'create' | 'update' | 'delete'; targetId?: number; payload?: Record<string, unknown>; reason?: string }): Proposal {
    let before: unknown = null;
    if (p.op !== 'create') {
      if (!p.targetId) throw new Error(`${p.op} needs the id of the ${p.kind}`);
      before = p.kind === 'guideline' ? this.getGuideline(p.targetId) : this.getRule(p.targetId);
      if (!before) throw new Error(`${p.kind} ${p.targetId} not found`);
    }
    const payload = p.payload ?? {};
    if (p.op !== 'delete') {
      const err =
        p.kind === 'guideline'
          ? validateGuideline(p.op === 'create' ? (payload as Partial<GuidelineInput>) : { ...(before as Guideline), ...payload })
          : validateRule(p.op === 'create' ? (payload as Partial<RuleInput>) : { ...(before as Rule), ...payload });
      if (err.length) throw new Error(`Invalid ${p.kind}: ${err.join('; ')}`);
    }
    const id = this.db.run(
      `INSERT INTO proposals (created_at, client, kind, op, target_id, payload_json, before_json, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [new Date().toISOString(), p.client, p.kind, p.op, p.targetId ?? null, JSON.stringify(payload), before ? JSON.stringify(before) : null, p.reason ?? ''],
    ).lastInsertRowid;
    return this.getProposal(id)!;
  }

  getProposal(id: number): Proposal | undefined {
    const r = this.db.get('SELECT * FROM proposals WHERE id = ?', [id]);
    return r ? this.rowToProposal(r) : undefined;
  }

  listProposals(status?: ProposalStatus, limit = 100): Proposal[] {
    const rows = status
      ? this.db.all('SELECT * FROM proposals WHERE status = ? ORDER BY id DESC LIMIT ?', [status, limit])
      : this.db.all('SELECT * FROM proposals ORDER BY id DESC LIMIT ?', [limit]);
    return rows.map((r) => this.rowToProposal(r));
  }

  setProposalStatus(id: number, status: ProposalStatus, result?: unknown): void {
    this.db.run('UPDATE proposals SET status = ?, decided_at = ?, result_json = ? WHERE id = ?', [
      status,
      new Date().toISOString(),
      result === undefined ? null : JSON.stringify(result),
      id,
    ]);
  }

  /** Apply an approved proposal; returns the resulting entity (or null for delete). */
  applyProposal(id: number, by: string): Guideline | Rule | null {
    const p = this.getProposal(id);
    if (!p) throw new Error(`Proposal ${id} not found`);
    if (p.status !== 'pending') throw new Error(`Proposal ${id} is already ${p.status}`);
    try {
      let out: Guideline | Rule | null = null;
      if (p.kind === 'guideline') {
        if (p.op === 'create') out = this.createGuideline(p.payload as unknown as GuidelineInput, by);
        else if (p.op === 'update') out = this.updateGuideline(p.targetId!, p.payload as Partial<GuidelineInput>, by);
        else this.deleteGuideline(p.targetId!, by);
      } else {
        if (p.op === 'create') out = this.createRule(p.payload as unknown as RuleInput, by);
        else if (p.op === 'update') out = this.updateRule(p.targetId!, p.payload as Partial<RuleInput>, by);
        else this.deleteRule(p.targetId!, by);
      }
      this.setProposalStatus(id, 'approved', out ? { id: out.id, version: out.version } : { deleted: p.targetId });
      return out;
    } catch (e) {
      this.setProposalStatus(id, 'failed', { error: (e as Error).message });
      throw e;
    }
  }

  // ------------------------------------------------------- synchronization

  private tombstone(kind: 'guideline' | 'rule', uid: string, at = new Date().toISOString()): void {
    this.db.run('INSERT INTO sync_tombstones (kind, uid, deleted_at) VALUES (?, ?, ?) ON CONFLICT(kind, uid) DO UPDATE SET deleted_at = excluded.deleted_at', [kind, uid, at]);
  }

  /** Deleted guidelines/rules since `since` (default: all kept). */
  listTombstones(): { kind: 'guideline' | 'rule' | 'note'; uid: string; deletedAt: string }[] {
    return this.db.all("SELECT * FROM sync_tombstones WHERE kind IN ('guideline', 'rule', 'note')").map((r) => ({ kind: r['kind'] as 'guideline' | 'rule' | 'note', uid: r['uid'] as string, deletedAt: r['deleted_at'] as string }));
  }

  /** Forget deletions older than `before` (they have reached the other computers by then). */
  pruneTombstones(before: string): void {
    this.db.run('DELETE FROM sync_tombstones WHERE deleted_at < ?', [before]);
  }

  getByUid(kind: 'guideline', uid: string): Guideline | undefined;
  getByUid(kind: 'rule', uid: string): Rule | undefined;
  getByUid(kind: 'guideline' | 'rule', uid: string): Guideline | Rule | undefined {
    const r = this.db.get(`SELECT * FROM ${kind === 'guideline' ? 'guidelines' : 'rules'} WHERE uid = ?`, [uid]);
    return r ? (kind === 'guideline' ? this.rowToGuideline(r) : this.rowToRule(r)) : undefined;
  }

  /** Give a local entity another uid (when another computer already has the same one under its uid). */
  adoptUid(kind: 'guideline' | 'rule', id: number, uid: string): void {
    this.db.run(`UPDATE ${kind === 'guideline' ? 'guidelines' : 'rules'} SET uid = ? WHERE id = ?`, [uid, id]);
  }

  /**
   * Write a guideline as another computer has it, keeping its uid and time of change (so it does not
   * look newer here and bounce back). Recorded in the history like any other change.
   */
  syncPutGuideline(uid: string, g: GuidelineInput, updatedAt: string, by: string): Guideline {
    const err = validateGuideline(g);
    if (err.length) throw new Error(`Invalid guideline: ${err.join('; ')}`);
    const cur = this.getByUid('guideline', uid);
    const vals = [g.title.trim(), g.body ?? '', g.scope, g.scope === 'global' ? null : (g.scopeValue?.trim() ?? null), g.enabled ?? true, updatedAt, by];
    if (cur) this.db.run('UPDATE guidelines SET title = ?, body = ?, scope = ?, scope_value = ?, enabled = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE uid = ?', [...vals, uid]);
    else this.db.run('INSERT INTO guidelines (title, body, scope, scope_value, enabled, updated_at, updated_by, uid, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)', [...vals, uid, updatedAt]);
    this.db.run(`DELETE FROM sync_tombstones WHERE kind = 'guideline' AND uid = ?`, [uid]);
    const out = this.getByUid('guideline', uid)!;
    this.history('guideline', out.id, out.version, out, by);
    return out;
  }

  syncPutRule(uid: string, r: RuleInput, updatedAt: string, by: string): Rule {
    const err = validateRule(r);
    if (err.length) throw new Error(`Invalid rule: ${err.join('; ')}`);
    const cur = this.getByUid('rule', uid);
    const vals = [r.name.trim(), r.accountId ?? null, r.enabled ?? true, r.match ?? 'all', JSON.stringify(r.conditions), JSON.stringify(r.actions), r.stop ?? false, updatedAt, by];
    if (cur)
      this.db.run(
        'UPDATE rules SET name = ?, account_id = ?, enabled = ?, match = ?, conditions_json = ?, actions_json = ?, stop = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE uid = ?',
        [...vals, uid],
      );
    else
      this.db.run(
        'INSERT INTO rules (name, account_id, enabled, match, conditions_json, actions_json, stop, updated_at, updated_by, uid, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
        [...vals, uid, updatedAt],
      );
    this.db.run(`DELETE FROM sync_tombstones WHERE kind = 'rule' AND uid = ?`, [uid]);
    const out = this.getByUid('rule', uid)!;
    this.history('rule', out.id, out.version, out, by);
    return out;
  }

  /** Apply a deletion made on another computer. */
  syncDelete(kind: 'guideline' | 'rule', uid: string, deletedAt: string, by: string): void {
    const cur = kind === 'guideline' ? this.getByUid('guideline', uid) : this.getByUid('rule', uid);
    if (cur) {
      this.db.run(`DELETE FROM ${kind === 'guideline' ? 'guidelines' : 'rules'} WHERE uid = ?`, [uid]);
      this.history(kind, cur.id, cur.version + 1, null, by);
    }
    this.tombstone(kind, uid, deletedAt);
  }

  // ---------------------------------------------------------------- export

  exportAll() {
    return {
      format: 'emailapp-playbook',
      version: 1,
      exportedAt: new Date().toISOString(),
      guidelines: this.listGuidelines().map(({ id: _id, uid: _uid, version: _v, createdAt: _c, updatedAt: _u, updatedBy: _b, ...g }) => g),
      rules: this.listRules().map(({ id: _id, uid: _uid, version: _v, createdAt: _c, updatedAt: _u, updatedBy: _b, hits: _h, lastHitAt: _l, ...r }) => r),
    };
  }

  importAll(data: unknown, by: string): { guidelines: number; rules: number } {
    const d = data as { format?: string; guidelines?: GuidelineInput[]; rules?: RuleInput[] };
    if (d?.format !== 'emailapp-playbook') throw new Error('Not an emailApp playbook export');
    let g = 0;
    let r = 0;
    for (const x of d.guidelines ?? []) {
      this.createGuideline(x, by);
      g++;
    }
    for (const x of d.rules ?? []) {
      this.createRule(x, by);
      r++;
    }
    return { guidelines: g, rules: r };
  }
}
