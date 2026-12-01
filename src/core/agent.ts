import type { EmailCore, FlagChange } from './core.js';
import type { Actor, AnnotationPatch, Approval } from './ai-store.js';
import type { Account, MessageFlags, SearchQuery, SendInput } from './types.js';

/** What an action needs from the account's AI policy. */
export type Capability = 'read' | 'organize' | 'move' | 'trash' | 'delete' | 'draft' | 'send' | 'folders' | 'delete_folder';

export class PolicyError extends Error {
  constructor(
    message: string,
    readonly accountId: string,
    readonly capability: Capability,
  ) {
    super(message);
    this.name = 'PolicyError';
  }
}

type Decision = { allowed: true; approval?: false } | { allowed: true; approval: true } | { allowed: false; reason: string };

/** Pure policy check, also used by the UI to grey out what the AI may not do. */
export function decide(account: Account, cap: Capability): Decision {
  const p = account.aiPolicy;
  const deny = (reason: string): Decision => ({ allowed: false, reason: `${reason} (account ${account.email}, AI level "${p.level}")` });
  if (cap === 'read') return { allowed: true };
  if (p.level === 'read') return deny('The account is read-only for AI');
  switch (cap) {
    case 'organize':
    case 'draft':
      return { allowed: true };
    case 'move':
    case 'folders':
      return p.allowMove ? { allowed: true } : deny('Moving messages is disabled for AI');
    case 'trash':
      return p.allowTrash ? { allowed: true } : deny('Moving to Trash is disabled for AI');
    case 'delete':
    case 'delete_folder':
      return p.allowPermanentDelete ? { allowed: true } : deny('Permanent deletion is disabled for AI');
    case 'send':
      if (p.level === 'send') return { allowed: true };
      if (p.level === 'send_with_approval') return { allowed: true, approval: true };
      return deny('Sending is disabled for AI; save a draft instead');
  }
}

type Undo =
  | { type: 'flags'; items: { id: number; flags: MessageFlags }[] }
  | { type: 'move'; items: { id: number; from: string }[] }
  | { type: 'draft'; accountId: string; messageId: string }
  | { type: 'annotation'; accountId: string; scope: 'message' | 'thread'; key: string; previous: unknown }
  | { type: 'folder_create'; accountId: string; path: string }
  | { type: 'folder_rename'; accountId: string; from: string; to: string };

export type BulkAction = 'mark_read' | 'mark_unread' | 'flag' | 'unflag' | 'tag' | 'untag' | 'move' | 'archive' | 'trash' | 'junk' | 'delete';

/**
 * Policy-checked, audited operations on behalf of one actor (an MCP client or the human UI). The MCP
 * server only ever talks to this class, so every AI mutation is checked against the account's
 * aiPolicy and lands in the audit log with enough information to undo it.
 */
export class Agent {
  constructor(
    readonly core: EmailCore,
    readonly actor: Actor = 'ai',
    readonly client = '',
  ) {}

  private check(accountId: string, cap: Capability): Decision {
    if (this.actor === 'user') return { allowed: true };
    const d = decide(this.core.getAccount(accountId), cap);
    if (!d.allowed) {
      this.core.ai.addAudit({ actor: this.actor, client: this.client, action: `denied:${cap}`, accountId, args: {}, status: 'denied', result: { reason: d.reason } });
      throw new PolicyError(d.reason, accountId, cap);
    }
    return d;
  }

  private audit(action: string, accountId: string | null, args: unknown, result: unknown, undo?: Undo, status: 'ok' | 'pending' = 'ok'): number {
    return this.core.ai.addAudit({ actor: this.actor, client: this.client, action, accountId, args, result, status, undo });
  }

  private group(ids: number[]): Map<string, number[]> {
    const m = new Map<string, number[]>();
    for (const id of ids) {
      const s = this.core.store.getSummary(id);
      if (!s) throw new Error(`Message ${id} not found`);
      m.set(s.accountId, [...(m.get(s.accountId) ?? []), id]);
    }
    return m;
  }

  // ---------------------------------------------------------------- flags

  async setFlags(ids: number[], change: FlagChange) {
    const groups = this.group(ids);
    for (const acc of groups.keys()) this.check(acc, 'organize');
    const before = ids.map((id) => ({ id, flags: this.core.store.getSummary(id)!.flags }));
    await this.core.setFlags(ids, change);
    const auditId = this.audit('set_flags', [...groups.keys()].join(','), { ids, change }, { count: ids.length }, { type: 'flags', items: before });
    return { updated: ids.length, auditId };
  }

  // ----------------------------------------------------------------- move

  /** destination: a folder path, or one of inbox | archive | trash | junk. */
  async move(ids: number[], destination: string) {
    const groups = this.group(ids);
    const plan: { accountId: string; ids: number[]; path: string }[] = [];
    for (const [acc, list] of groups) {
      const f = this.core.store.getFolder(acc, destination);
      if (!f) throw new Error(`Account ${acc} has no folder "${destination}"`);
      this.check(acc, f.specialUse === 'trash' ? 'trash' : 'move');
      plan.push({ accountId: acc, ids: list, path: f.path });
    }
    const before = ids.map((id) => ({ id, from: this.core.store.getSummary(id)!.folder }));
    for (const p of plan) await this.core.move(p.ids, p.path);
    const auditId = this.audit('move', [...groups.keys()].join(','), { ids, destination }, { moved: ids.length }, { type: 'move', items: before });
    return { moved: ids.length, destination, auditId };
  }

  async deletePermanently(ids: number[]) {
    const groups = this.group(ids);
    for (const acc of groups.keys()) this.check(acc, 'delete');
    const subjects = ids.map((id) => this.core.store.getSummary(id)!.subject);
    await this.core.deletePermanently(ids);
    const auditId = this.audit('delete_permanently', [...groups.keys()].join(','), { ids, subjects }, { deleted: ids.length });
    return { deleted: ids.length, auditId };
  }

  // ----------------------------------------------------------------- bulk

  async bulk(query: SearchQuery, action: BulkAction, opts: { folder?: string; tag?: string; dryRun?: boolean; max?: number } = {}) {
    const max = Math.min(opts.max ?? 200, 1000);
    const r = this.core.search({ ...query, limit: max, offset: 0 });
    const ids = r.messages.map((m) => m.id);
    if (opts.dryRun !== false) {
      return {
        dryRun: true,
        matched: r.total,
        wouldAffect: ids.length,
        sample: r.messages.slice(0, 15).map((m) => ({ id: m.id, date: m.date, from: m.from?.address, subject: m.subject, folder: m.folder })),
        note: r.total > ids.length ? `Only the first ${ids.length} of ${r.total} would be affected; run again for the rest.` : undefined,
      };
    }
    if (!ids.length) return { dryRun: false, affected: 0 };
    let result: unknown;
    switch (action) {
      case 'mark_read':
        result = await this.setFlags(ids, { seen: true });
        break;
      case 'mark_unread':
        result = await this.setFlags(ids, { seen: false });
        break;
      case 'flag':
        result = await this.setFlags(ids, { flagged: true });
        break;
      case 'unflag':
        result = await this.setFlags(ids, { flagged: false });
        break;
      case 'tag':
      case 'untag': {
        if (!opts.tag) throw new Error('tag is required');
        result = await this.setFlags(ids, action === 'tag' ? { addKeywords: [opts.tag] } : { removeKeywords: [opts.tag] });
        break;
      }
      case 'move':
        if (!opts.folder) throw new Error('folder is required');
        result = await this.move(ids, opts.folder);
        break;
      case 'archive':
      case 'trash':
      case 'junk':
        result = await this.move(ids, action);
        break;
      case 'delete':
        result = await this.deletePermanently(ids);
        break;
    }
    return { dryRun: false, affected: ids.length, remaining: Math.max(0, r.total - ids.length), result };
  }

  // -------------------------------------------------------------- compose

  async saveDraft(input: SendInput) {
    this.check(input.accountId, 'draft');
    const r = await this.core.saveDraft(input);
    const draft = this.core.search({ accountId: input.accountId, folder: 'drafts', limit: 50 }).messages.find((m) => m.messageId === r.messageId);
    const auditId = this.audit('save_draft', input.accountId, redact(input), r, { type: 'draft', accountId: input.accountId, messageId: r.messageId });
    return { ...r, draftId: draft?.id ?? null, auditId };
  }

  /** Send now, or queue for the user's approval, depending on the account policy. */
  async send(input: SendInput, reason = '') {
    const d = this.check(input.accountId, 'send');
    if (d.allowed && d.approval) {
      const approvalId = this.core.ai.addApproval({ accountId: input.accountId, client: this.client, payload: input, reason });
      const auditId = this.audit('send_requested', input.accountId, redact(input), { approvalId }, undefined, 'pending');
      this.core.emit('change', this.core.store.recordChange('message.sent', input.accountId, `approval:${approvalId}`, { pendingApproval: true, subject: input.subject }));
      return {
        status: 'pending_approval' as const,
        approvalId,
        auditId,
        message: 'Queued. The user must approve it in MCP Mail Client before it is sent; poll get_approval or wait_for_changes.',
      };
    }
    const r = await this.core.send(input);
    const auditId = this.audit('send', input.accountId, redact(input), r);
    return { status: 'sent' as const, ...r, auditId };
  }

  // ----------------------------------------------------------- annotations

  annotate(messageId: number, scope: 'message' | 'thread', patch: AnnotationPatch) {
    const s = this.core.store.getSummary(messageId);
    if (!s) throw new Error(`Message ${messageId} not found`);
    const key = scope === 'thread' ? s.threadId : (s.messageId ?? `local:${s.id}`);
    const r = this.core.ai.setAnnotation(s.accountId, scope, key, patch, this.client || this.actor);
    this.audit('annotate', s.accountId, { messageId, scope, patch }, { key }, { type: 'annotation', accountId: s.accountId, scope, key, previous: r.previous });
    this.core.emit('change', this.core.store.recordChange('annotation.updated', s.accountId, key, { scope, messageId }));
    return r.current;
  }

  /** Annotations attached to a message: its own and its thread's. */
  annotationsFor(messageId: number) {
    const s = this.core.store.getSummary(messageId);
    if (!s) return { message: null, thread: null };
    return {
      message: this.core.ai.getAnnotation(s.accountId, 'message', s.messageId ?? `local:${s.id}`) ?? null,
      thread: this.core.ai.getAnnotation(s.accountId, 'thread', s.threadId) ?? null,
    };
  }

  // --------------------------------------------------------------- folders

  async createFolder(accountId: string, path: string) {
    this.check(accountId, 'folders');
    await this.core.createFolder(accountId, path);
    return { created: path, auditId: this.audit('create_folder', accountId, { path }, {}, { type: 'folder_create', accountId, path }) };
  }

  async renameFolder(accountId: string, path: string, newPath: string) {
    this.check(accountId, 'folders');
    await this.core.renameFolder(accountId, path, newPath);
    return { renamed: { from: path, to: newPath }, auditId: this.audit('rename_folder', accountId, { path, newPath }, {}, { type: 'folder_rename', accountId, from: path, to: newPath }) };
  }

  async deleteFolder(accountId: string, path: string) {
    this.check(accountId, 'delete_folder');
    await this.core.deleteFolder(accountId, path);
    return { deleted: path, auditId: this.audit('delete_folder', accountId, { path }, {}) };
  }

  // ------------------------------------------------------------------ undo

  async undo(auditId: number) {
    const e = this.core.ai.getAudit(auditId);
    if (!e) throw new Error(`Audit entry ${auditId} not found`);
    if (!e.undoable || !e.undo) throw new Error(`Action ${auditId} (${e.action}) cannot be undone${e.undoneAt ? ' – already undone' : ''}`);
    const u = e.undo as Undo;
    const skipped: number[] = [];
    switch (u.type) {
      case 'flags':
        for (const it of u.items) {
          const cur = this.core.store.getSummary(it.id);
          if (!cur) {
            skipped.push(it.id);
            continue;
          }
          await this.core.setFlags([it.id], {
            seen: it.flags.seen,
            flagged: it.flags.flagged,
            answered: it.flags.answered,
            addKeywords: it.flags.keywords.filter((k) => !cur.flags.keywords.includes(k)),
            removeKeywords: cur.flags.keywords.filter((k) => !it.flags.keywords.includes(k)),
          });
        }
        break;
      case 'move': {
        const byFrom = new Map<string, number[]>();
        for (const it of u.items) {
          if (!this.core.store.getSummary(it.id)) skipped.push(it.id);
          else byFrom.set(it.from, [...(byFrom.get(it.from) ?? []), it.id]);
        }
        for (const [from, ids] of byFrom) await this.core.move(ids, from);
        break;
      }
      case 'draft': {
        const d = this.core.search({ accountId: u.accountId, folder: 'drafts', limit: 500 }).messages.find((m) => m.messageId === u.messageId);
        if (d) await this.core.deletePermanently([d.id]);
        break;
      }
      case 'annotation':
        this.core.ai.restoreAnnotation(u.accountId, u.scope, u.key, u.previous as never);
        this.core.emit('change', this.core.store.recordChange('annotation.updated', u.accountId, u.key, { scope: u.scope }));
        break;
      case 'folder_create':
        await this.core.deleteFolder(u.accountId, u.path);
        break;
      case 'folder_rename':
        await this.core.renameFolder(u.accountId, u.to, u.from);
        break;
    }
    this.core.ai.markUndone(auditId);
    this.audit('undo', e.accountId, { auditId }, { undid: e.action, skipped });
    return { undone: auditId, action: e.action, skipped };
  }
}

/** Keep the audit log readable: don't store attachment bytes. */
function redact(input: SendInput) {
  return {
    ...input,
    attachments: input.attachments?.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.content?.length })),
  };
}

/** Human decision on a queued AI send (UI/CLI only – never exposed over MCP). */
export async function decideApproval(core: EmailCore, id: number, approve: boolean): Promise<Approval> {
  const a = core.ai.getApproval(id);
  if (!a) throw new Error(`Approval ${id} not found`);
  if (a.status !== 'pending') throw new Error(`Approval ${id} is already ${a.status}`);
  if (!approve) {
    core.ai.setApprovalStatus(id, 'rejected');
  } else {
    core.ai.setApprovalStatus(id, 'approved');
    try {
      const r = await core.send(a.payload as unknown as SendInput);
      core.ai.setApprovalStatus(id, 'sent', r);
      core.ai.addAudit({ actor: 'user', client: 'approval', action: 'send_approved', accountId: a.accountId, args: { approvalId: id }, result: r, status: 'ok' });
    } catch (e) {
      core.ai.setApprovalStatus(id, 'failed', { error: (e as Error).message });
    }
  }
  core.emit('change', core.store.recordChange('message.updated', a.accountId, `approval:${id}`, { approval: core.ai.getApproval(id)!.status }));
  return core.ai.getApproval(id)!;
}

/** Human decision on a guideline/rule change proposed by the AI (UI/CLI only, never exposed over MCP). */
export function decideProposal(core: EmailCore, id: number, approve: boolean) {
  const p = core.playbook.getProposal(id);
  if (!p) throw new Error(`Proposal ${id} not found`);
  if (p.status !== 'pending') throw new Error(`Proposal ${id} is already ${p.status}`);
  if (!approve) {
    core.playbook.setProposalStatus(id, 'rejected');
  } else {
    const out = core.playbook.applyProposal(id, `vy (návrh od ${p.client || 'AI'})`);
    core.ai.addAudit({
      actor: 'user',
      client: 'approval',
      action: `${p.kind}_${p.op}`,
      accountId: null,
      args: { proposalId: id },
      result: out ? { id: out.id, version: out.version } : { deleted: p.targetId },
      status: 'ok',
    });
  }
  core.playbookChanged('proposal', id);
  return core.playbook.getProposal(id)!;
}
