import { ImapFlow, type FetchMessageObject, type MailboxObject } from 'imapflow';
import type { Store, MessageInsert } from '../store.js';
import type { Account, Change, Folder, MessageFlags, SpecialUse, SyncReport, Unsubscribe } from '../types.js';
import {
  attachmentsFromStructure,
  detectSpecialUse,
  encodeKeyword,
  isReportStructure,
  flagsFromSet,
  normAddresses,
  normMsgId,
  parseHeaderBlock,
  parseMsgIdList,
  parseReceipt,
  parseListUnsubscribe,
  parseSource,
  type BodyNode,
} from '../mime/parse.js';

const HEADER_CHUNK = 200;
const BODY_CHUNK = 20;
const BODY_PASS_LIMIT = 300;

export interface SessionDeps {
  store: Store;
  getPassword: () => Promise<string>;
  onChange: (c: Change) => void;
  /** New messages that arrived in a folder after its first sync (rules engine hook). */
  onNewMessages?: (folder: Folder, ids: number[]) => void;
  /** Receipts just recorded (kept in the receipts table): the messages themselves may be cleared away. */
  onReceipts?: (folder: Folder, ids: number[]) => void;
  log?: (msg: string, extra?: unknown) => void;
}

/**
 * One folder per special role (Archive, Junk, ...). A server may have several candidates, e.g. both
 * "Archive" and "Archiv": the folder the server itself flags (SPECIAL-USE) wins, then the first one in
 * the server's list; the others keep their own names as ordinary folders.
 */
export function assignSpecialUse(
  list: { path: string; name: string; specialUse?: string; specialUseSource?: string }[],
): Map<string, SpecialUse> {
  const candidates = list
    .map((box, order) => {
      const use = detectSpecialUse(box.specialUse, box.path, box.name);
      const fromServer = !!box.specialUse && (box.specialUseSource === 'extension' || box.specialUseSource === 'user');
      return { path: box.path, use, rank: fromServer ? 0 : 1, order };
    })
    .filter((x): x is { path: string; use: SpecialUse; rank: number; order: number } => !!x.use)
    .sort((a, b) => a.rank - b.rank || a.order - b.order);
  const taken = new Set<SpecialUse>();
  const out = new Map<string, SpecialUse>();
  for (const c of candidates) {
    if (taken.has(c.use)) continue;
    taken.add(c.use);
    out.set(c.path, c.use);
  }
  return out;
}

const chunk = <T>(a: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

function toIso(d: Date | string | undefined, fallback?: Date | string): string {
  for (const v of [d, fallback]) {
    if (!v) continue;
    const t = new Date(v);
    if (!Number.isNaN(t.getTime())) return t.toISOString();
  }
  return new Date().toISOString();
}

/** Flag names as IMAP expects them. */
export function imapFlagNames(f: Partial<Pick<MessageFlags, 'seen' | 'flagged' | 'answered' | 'draft'>>): string[] {
  const out: string[] = [];
  if (f.seen) out.push('\\Seen');
  if (f.flagged) out.push('\\Flagged');
  if (f.answered) out.push('\\Answered');
  if (f.draft) out.push('\\Draft');
  return out;
}

/**
 * One account's live IMAP connection: sync, IDLE-based push, and server-side actions. All work is
 * serialised through `queue` so syncs and user/AI actions never interleave on the connection.
 */
export class AccountSession {
  private client: ImapFlow | null = null;
  private connecting: Promise<ImapFlow> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private watching = false;
  private timer: NodeJS.Timeout | null = null;
  private idleDebounce: NodeJS.Timeout | null = null;
  private reconnectDelay = 2000;
  private closed = false;
  lastError: string | null = null;
  lastSync: string | null = null;

  constructor(
    public account: Account,
    private deps: SessionDeps,
  ) {}

  private get store() {
    return this.deps.store;
  }

  private log(msg: string, extra?: unknown) {
    this.deps.log?.(`[${this.account.id}] ${msg}`, extra);
  }

  /** Run fn exclusively on this account's connection. */
  private run<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => fn(await this.connection()));
    this.queue = next.catch(() => undefined);
    return next;
  }

  get connected(): boolean {
    return !!this.client?.usable;
  }

  private async connection(): Promise<ImapFlow> {
    if (this.client?.usable) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const { imap } = this.account;
      const client = new ImapFlow({
        host: imap.host,
        port: imap.port,
        secure: imap.secure,
        auth: { user: imap.user, pass: await this.deps.getPassword() },
        logger: false,
        emitLogs: false,
        // Enter IDLE 1 s after the last command (default 15 s) so new mail is pushed almost instantly.
        autoIdleDelay: 1000,
      });
      client.on('error', (err: Error) => {
        this.lastError = err.message;
        this.log('imap error', err.message);
      });
      client.on('close', () => {
        if (this.client === client) this.client = null;
        if (this.watching && !this.closed) this.scheduleReconnect();
      });
      client.on('exists', (d: { path: string }) => this.onServerEvent(d.path));
      client.on('expunge', (d: { path: string }) => this.onServerEvent(d.path));
      client.on('flags', (d: { path: string }) => this.onServerEvent(d.path));
      await client.connect();
      this.client = client;
      this.lastError = null;
      this.reconnectDelay = 2000;
      return client;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  /** Verify credentials and server reachability without touching the cache. */
  async test(): Promise<{ ok: true; folders: number } | { ok: false; error: string }> {
    try {
      const n = await this.run(async (c) => (await c.list()).length);
      return { ok: true, folders: n };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  // ------------------------------------------------------------------- sync

  private inSync = new Set<string>();

  private onServerEvent(path: string) {
    if (!this.watching || this.inSync.has(path)) return;
    if (this.idleDebounce) clearTimeout(this.idleDebounce);
    this.idleDebounce = setTimeout(() => {
      const folder = this.store.getFolder(this.account.id, path);
      if (folder) this.syncFolders([folder]).catch((e) => this.log('push sync failed', (e as Error).message));
    }, 750);
  }

  private wantedFolder(f: { path: string; subscribed: boolean; specialUse: string | null }): boolean {
    const sel = this.account.settings.syncFolders;
    if (sel === 'all') return true;
    if (sel === 'subscribed') return f.subscribed || f.specialUse === 'inbox';
    return sel.includes(f.path) || f.specialUse === 'inbox';
  }

  /** Refresh the folder list from the server; returns folders to sync. */
  async refreshFolders(): Promise<Folder[]> {
    return this.run(async (c) => {
      const list = (await c.list()).filter((box) => !box.flags.has('\\Noselect') && !box.flags.has('\\NonExistent'));
      const roles = assignSpecialUse(list);
      const seen = new Set<string>();
      for (const box of list) {
        seen.add(box.path);
        const { id, created } = this.store.upsertFolder({
          accountId: this.account.id,
          path: box.path,
          name: box.name,
          delimiter: box.delimiter ?? '/',
          specialUse: roles.get(box.path) ?? null,
          subscribed: !!box.subscribed,
        });
        if (created) this.emit('folder.added', id, { path: box.path });
      }
      for (const f of this.store.listFolders(this.account.id)) {
        if (!seen.has(f.path)) {
          this.store.deleteFolder(f.id);
          this.emit('folder.removed', f.id, { path: f.path });
        }
      }
      return this.store.listFolders(this.account.id).filter((f) => this.wantedFolder(f));
    });
  }

  async syncAll(): Promise<SyncReport> {
    const folders = await this.refreshFolders();
    return this.syncFolders(folders);
  }

  async syncFolders(folders: Folder[]): Promise<SyncReport> {
    const started = Date.now();
    const report: SyncReport = {
      accountId: this.account.id,
      folders: 0,
      added: 0,
      updated: 0,
      removed: 0,
      errors: [],
      durationMs: 0,
    };
    // INBOX first so the most important mail shows up soonest.
    const ordered = [...folders].sort((a, b) => +(b.specialUse === 'inbox') - +(a.specialUse === 'inbox'));
    for (const f of ordered) {
      try {
        const r = await this.run((c) => this.syncFolder(c, f));
        report.folders++;
        report.added += r.added;
        report.updated += r.updated;
        report.removed += r.removed;
        if (r.addedIds.length && !r.initial) this.deps.onNewMessages?.(f, r.addedIds);
        if (r.receiptIds.length) this.deps.onReceipts?.(f, r.receiptIds);
      } catch (e) {
        report.errors.push(`${f.path}: ${(e as Error).message}`);
      }
    }
    await this.run((c) => this.selectInboxForIdle(c)).catch(() => undefined);
    this.lastSync = new Date().toISOString();
    report.durationMs = Date.now() - started;
    return report;
  }

  private async selectInboxForIdle(c: ImapFlow) {
    const inbox = this.store.getFolder(this.account.id, 'inbox');
    if (!inbox) return;
    const lock = await c.getMailboxLock(inbox.path, { readOnly: true });
    lock.release(); // mailbox stays selected; imapflow enters IDLE on its own when the connection is idle
  }

  private emit(kind: Change['kind'], entityId: string | number, data: Record<string, unknown> = {}) {
    this.deps.onChange(this.store.recordChange(kind, this.account.id, entityId, data));
  }

  private async syncFolder(
    c: ImapFlow,
    folder: Folder,
  ): Promise<{ added: number; updated: number; removed: number; addedIds: number[]; receiptIds: number[]; initial: boolean }> {
    const res = { added: 0, updated: 0, removed: 0, addedIds: [] as number[], receiptIds: [] as number[], initial: false };
    this.inSync.add(folder.path);
    const lock = await c.getMailboxLock(folder.path, { readOnly: true });
    try {
      const mb = c.mailbox as MailboxObject;
      const uidValidity = String(mb.uidValidity);
      let state = this.store.getFolderSyncState(folder.id);
      if (state.uidvalidity && state.uidvalidity !== uidValidity) {
        this.log(`UIDVALIDITY changed on ${folder.path}, resyncing`);
        this.store.clearFolderMessages(folder.id);
        state = { uidvalidity: null, highestModseq: null, seenUid: 0 };
      }
      const local = this.store.localUids(folder.id);
      const maxUid = this.store.maxUid(folder.id);
      // Highest UID downloaded so far: anything above it arrived since the last sync (new mail).
      const seenUid = Math.max(state.seenUid, maxUid);
      res.initial = !state.uidvalidity && maxUid === 0;
      let topUid = seenUid;

      // 1) messages to download: everything in the "how many days" window that is not here yet (so a
      // longer window, or mail missing for any other reason, is filled in), plus anything newer than
      // what we have seen, whatever its date.
      let newUids: number[] = [];
      if (mb.exists > 0) {
        const days = this.account.settings.initialSyncDays;
        const q = days > 0 ? { since: new Date(Date.now() - days * 86400_000) } : { all: true };
        const wanted = new Set((await c.search(q, { uid: true })) || []);
        if (seenUid > 0) for (const u of (await c.search({ uid: `${seenUid + 1}:*` }, { uid: true })) || []) if (u > seenUid) wanted.add(u);
        newUids = [...wanted].filter((u) => !local.has(u));
      }
      for (const part of chunk(newUids.sort((a, b) => a - b), HEADER_CHUNK)) {
        const batch: FetchMessageObject[] = [];
        for await (const m of c.fetch(
          part.join(','),
          {
            uid: true,
            flags: true,
            envelope: true,
            bodyStructure: true,
            size: true,
            internalDate: true,
            headers: ['references', 'in-reply-to', 'list-unsubscribe', 'list-unsubscribe-post'],
          },
          { uid: true },
        )) {
          batch.push(m);
        }
        // Read receipts and delivery reports are small: read them now, so the ones that confirm a
        // message of ours never show up (or notify) as mail of their own.
        const reports = new Map<number, Buffer>();
        const reportUids = batch.filter((m) => !local.has(m.uid) && isReportStructure(m.bodyStructure as BodyNode | undefined)).map((m) => m.uid);
        if (reportUids.length) {
          for await (const m of c.fetch(reportUids.join(','), { uid: true, source: true }, { uid: true })) if (m.source) reports.set(m.uid, m.source);
        }
        for (const m of batch) {
          if (local.has(m.uid)) continue;
          const source = reports.get(m.uid);
          const receipt = source ? this.receiptOf(source) : null;
          const id = this.store.insertMessage({ ...this.toInsert(folder, m), receipt });
          if (source) await parseSource(source).then((b) => this.store.setBody(id, b), () => undefined);
          res.added++;
          // Only mail that arrived since the last sync counts as new (notifications, rules); the first
          // import and older mail filled in from the window do not.
          const fresh = !res.initial && m.uid > seenUid;
          if (fresh && !receipt) res.addedIds.push(id);
          if (receipt) res.receiptIds.push(id);
          topUid = Math.max(topUid, m.uid);
          this.emit('message.added', id, { folder: folder.path, subject: m.envelope?.subject ?? '', fresh, ...(receipt ? { receipt: true } : {}) });
        }
      }

      // 2) flag changes and deletions for messages we already had
      if (local.size) {
        const serverUids = new Set((await c.search({ all: true }, { uid: true })) || []);
        for (const [uid, row] of local) {
          if (!serverUids.has(uid)) {
            this.store.deleteMessage(row.id);
            local.delete(uid);
            res.removed++;
            this.emit('message.removed', row.id, { folder: folder.path });
          }
        }
        if (local.size) {
          const useModseq = !!(mb.highestModseq && state.highestModseq);
          const range = `1:${maxUid || '*'}`;
          for await (const m of c.fetch(
            range,
            { uid: true, flags: true },
            useModseq ? { uid: true, changedSince: BigInt(state.highestModseq!) } : { uid: true },
          )) {
            const row = local.get(m.uid);
            if (!row) continue;
            const flags = flagsFromSet(m.flags);
            if (flagsKey(flags) !== row.flagsKey) {
              this.store.setFlags(row.id, flags);
              res.updated++;
              this.emit('message.updated', row.id, { flags });
            }
          }
        }
      }

      // 3) bodies for small messages (large ones load lazily on open)
      await this.fetchBodies(c, folder);

      this.store.setFolderSyncState(folder.id, {
        uidvalidity: uidValidity,
        highestModseq: mb.highestModseq ? String(mb.highestModseq) : null,
        seenUid: topUid,
      });
      return res;
    } finally {
      lock.release();
      this.inSync.delete(folder.path);
    }
  }

  /**
   * The receipt to keep off the lists, or null to show the message as usual. Read and positive delivery
   * receipts are hidden whenever they name a message; a failure report only when the failed message
   * is ours, so a bounce of unknown origin stays visible.
   */
  private receiptOf(source: Buffer): MessageInsert['receipt'] {
    const r = parseReceipt(source);
    if (!r) return null;
    if (r.kind === 'failed' && !this.store.hasMessageId(this.account.id, r.for)) return null;
    return r;
  }

  private toInsert(folder: Folder, m: FetchMessageObject): MessageInsert {
    const env = m.envelope ?? ({} as NonNullable<FetchMessageObject['envelope']>);
    const hdr = parseHeaderBlock(m.headers);
    const attachments = attachmentsFromStructure(m.bodyStructure as BodyNode | undefined);
    const from = normAddresses(env.from)[0] ?? null;
    return {
      accountId: this.account.id,
      folderId: folder.id,
      uid: m.uid,
      messageId: normMsgId(env.messageId),
      inReplyTo: normMsgId(env.inReplyTo ?? hdr['in-reply-to']),
      references: parseMsgIdList(hdr['references']),
      subject: env.subject ?? '',
      from,
      to: normAddresses(env.to),
      cc: normAddresses(env.cc),
      bcc: normAddresses(env.bcc),
      replyTo: normAddresses(env.replyTo),
      date: toIso(env.date, m.internalDate),
      size: m.size ?? 0,
      flags: flagsFromSet(m.flags),
      hasAttachments: attachments.some((a) => !a.inline),
      attachments,
      unsubscribe: parseListUnsubscribe(hdr['list-unsubscribe'], hdr['list-unsubscribe-post']),
    };
  }

  private async fetchBodies(c: ImapFlow, folder: Folder) {
    const missing = this.store.missingBodies(folder.id, this.account.settings.maxBodyBytes, BODY_PASS_LIMIT);
    const byUid = new Map(missing.map((m) => [m.uid, m.id]));
    for (const part of chunk(missing.map((m) => m.uid), BODY_CHUNK)) {
      const got: { id: number; source: Buffer }[] = [];
      for await (const m of c.fetch(part.join(','), { uid: true, source: true }, { uid: true })) {
        const id = byUid.get(m.uid);
        if (id && m.source) got.push({ id, source: m.source });
      }
      for (const g of got) {
        try {
          this.store.setBody(g.id, await parseSource(g.source));
        } catch (e) {
          this.log(`body parse failed for ${g.id}`, (e as Error).message);
          this.store.setBody(g.id, { text: '', html: null });
        }
      }
    }
  }

  /** Download and cache the body of one message (used when opening a message that was too big). */
  async fetchBody(messageId: number): Promise<void> {
    const loc = this.store.getLocation(messageId);
    if (!loc) throw new Error(`Message ${messageId} not found`);
    await this.run(async (c) => {
      const lock = await c.getMailboxLock(loc.folderPath, { readOnly: true });
      try {
        const m = await c.fetchOne(String(loc.uid), { uid: true, source: true }, { uid: true });
        if (!m || !m.source) throw new Error('Message no longer exists on the server');
        this.store.setBody(messageId, await parseSource(m.source));
      } finally {
        lock.release();
      }
    });
  }

  /** How to unsubscribe according to the message's headers on the server; null = they do not say. */
  async fetchUnsubscribe(messageId: number): Promise<Unsubscribe | null> {
    const loc = this.store.getLocation(messageId);
    if (!loc) throw new Error(`Message ${messageId} not found`);
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(loc.folderPath, { readOnly: true });
      try {
        const m = await c.fetchOne(String(loc.uid), { uid: true, headers: ['list-unsubscribe', 'list-unsubscribe-post'] }, { uid: true });
        if (!m) return null;
        const hdr = parseHeaderBlock(m.headers);
        return parseListUnsubscribe(hdr['list-unsubscribe'], hdr['list-unsubscribe-post']);
      } finally {
        lock.release();
      }
    });
  }

  /** The whole message as stored on the server (RFC 5322 source). */
  async fetchSource(messageId: number): Promise<Buffer> {
    const loc = this.store.getLocation(messageId);
    if (!loc) throw new Error(`Message ${messageId} not found`);
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(loc.folderPath, { readOnly: true });
      try {
        const m = await c.fetchOne(String(loc.uid), { uid: true, source: true }, { uid: true });
        if (!m || !m.source) throw new Error('Message no longer exists on the server');
        return m.source;
      } finally {
        lock.release();
      }
    });
  }

  async downloadPart(messageId: number, partId: string): Promise<Buffer> {
    const loc = this.store.getLocation(messageId);
    if (!loc) throw new Error(`Message ${messageId} not found`);
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(loc.folderPath, { readOnly: true });
      try {
        const d = await c.download(String(loc.uid), partId, { uid: true });
        if (!d.content) throw new Error('Attachment not found on the server');
        const bufs: Buffer[] = [];
        for await (const b of d.content) bufs.push(b as Buffer);
        return Buffer.concat(bufs);
      } finally {
        lock.release();
      }
    });
  }

  // ---------------------------------------------------------------- actions

  /** Group local message ids by folder so each folder is selected once. */
  private groupByFolder(ids: number[]) {
    const groups = new Map<string, { folderId: number; items: { id: number; uid: number }[] }>();
    for (const id of ids) {
      const loc = this.store.getLocation(id);
      if (!loc || loc.accountId !== this.account.id) throw new Error(`Message ${id} does not belong to account ${this.account.id}`);
      const g = groups.get(loc.folderPath) ?? { folderId: loc.folderId, items: [] };
      g.items.push({ id, uid: loc.uid });
      groups.set(loc.folderPath, g);
    }
    return groups;
  }

  /**
   * `add` / `remove` hold system flags ("\\Seen") and tag names; tag names are encoded into valid
   * IMAP keywords here. Throws if the server did not store a tag it was asked to add, so a dropped
   * tag is never reported as done.
   */
  async updateFlags(ids: number[], add: string[], remove: string[]): Promise<void> {
    if (!ids.length || (!add.length && !remove.length)) return;
    const wire = (f: string) => (f.startsWith('\\') ? f : encodeKeyword(f));
    const addWire = add.map(wire);
    const removeWire = remove.map(wire);
    const addedTags = add.filter((f) => !f.startsWith('\\'));
    const missing: { id: number; tags: string[] }[] = [];
    await this.run(async (c) => {
      for (const [path, g] of this.groupByFolder(ids)) {
        const lock = await c.getMailboxLock(path);
        try {
          const range = g.items.map((i) => i.uid).join(',');
          if (addWire.length) await c.messageFlagsAdd(range, addWire, { uid: true });
          if (removeWire.length) await c.messageFlagsRemove(range, removeWire, { uid: true });
          const byUid = new Map(g.items.map((i) => [i.uid, i.id]));
          for await (const m of c.fetch(range, { uid: true, flags: true }, { uid: true })) {
            const id = byUid.get(m.uid);
            if (!id) continue;
            const flags = flagsFromSet(m.flags);
            this.store.setFlags(id, flags);
            this.emit('message.updated', id, { flags });
            const lost = addedTags.filter((t) => !flags.keywords.some((k) => k.toLowerCase() === t.toLowerCase()));
            if (lost.length) missing.push({ id, tags: lost });
          }
        } finally {
          lock.release();
        }
      }
    });
    if (missing.length) {
      const tags = [...new Set(missing.flatMap((m) => m.tags))].map((t) => `"${t}"`).join(', ');
      throw new Error(
        `The server did not store tag ${tags} on ${missing.length} message(s) (ids ${missing.map((m) => m.id).join(', ')}). ` +
          'The folder may not allow custom keywords.',
      );
    }
  }

  async move(ids: number[], destPath: string): Promise<void> {
    const dest = this.store.getFolder(this.account.id, destPath);
    if (!dest) throw new Error(`Folder "${destPath}" not found`);
    await this.run(async (c) => {
      for (const [path, g] of this.groupByFolder(ids)) {
        if (path === dest.path) continue;
        const lock = await c.getMailboxLock(path);
        try {
          const r = await c.messageMove(g.items.map((i) => i.uid).join(','), dest.path, { uid: true });
          for (const it of g.items) {
            const newUid = r && r.uidMap?.get(it.uid);
            if (newUid) {
              this.store.relocateMessage(it.id, dest.id, newUid);
              this.emit('message.updated', it.id, { folder: dest.path });
            } else {
              // Server without UIDPLUS: drop the row, the next sync of dest picks the message up again.
              this.store.deleteMessage(it.id);
              this.emit('message.removed', it.id, { folder: path, movedTo: dest.path });
            }
          }
        } finally {
          lock.release();
        }
      }
    });
  }

  /** Permanently delete (flag \Deleted + expunge). */
  async expunge(ids: number[]): Promise<void> {
    await this.run(async (c) => {
      for (const [path, g] of this.groupByFolder(ids)) {
        const lock = await c.getMailboxLock(path);
        try {
          await c.messageDelete(g.items.map((i) => i.uid).join(','), { uid: true });
          for (const it of g.items) {
            this.store.deleteMessage(it.id);
            this.emit('message.removed', it.id, { folder: path, permanent: true });
          }
        } finally {
          lock.release();
        }
      }
    });
  }

  async append(path: string, raw: Buffer, flags: string[]): Promise<void> {
    await this.run(async (c) => {
      await c.append(path, raw, flags, new Date());
    });
    const f = this.store.getFolder(this.account.id, path);
    if (f) await this.syncFolders([f]);
  }

  async createFolder(path: string): Promise<void> {
    await this.run(async (c) => {
      await c.mailboxCreate(path);
    });
    await this.refreshFolders();
  }

  async renameFolder(path: string, newPath: string): Promise<void> {
    const f = this.store.getFolder(this.account.id, path);
    // Subscriptions do not always follow a rename; keep the renamed folders as subscribed as they were.
    const subscribed = this.store
      .listFolders(this.account.id)
      .filter((x) => x.subscribed && (x.path === path || (f && x.path.startsWith(path + f.delimiter))))
      .map((x) => newPath + x.path.slice(path.length));
    await this.run(async (c) => {
      await c.mailboxRename(path, newPath);
      for (const p of subscribed) await c.mailboxSubscribe(p).catch(() => undefined);
    });
    if (f && f.path === path) {
      this.store.renameFolder(this.account.id, path, newPath, f.delimiter);
      this.emit('folder.renamed', f.id, { from: path, to: newPath });
    }
    await this.refreshFolders();
  }

  async deleteFolder(path: string): Promise<void> {
    await this.run(async (c) => {
      await c.mailboxDelete(path);
    });
    await this.refreshFolders();
  }

  // ---------------------------------------------------------------- lifecycle

  /** Keep the account in sync: IDLE push for INBOX plus a periodic full sync. */
  startWatching(): void {
    if (this.watching) return;
    this.watching = true;
    this.closed = false;
    const tick = () =>
      this.syncAll()
        .then((r) => r.errors.length && this.log('sync errors', r.errors))
        .catch((e) => {
          this.lastError = (e as Error).message;
          this.log('sync failed', this.lastError);
        });
    void tick();
    const every = Math.max(1, this.account.settings.syncIntervalMinutes) * 60_000;
    this.timer = setInterval(tick, every);
  }

  private scheduleReconnect() {
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 5 * 60_000);
    this.log(`connection lost, reconnecting in ${delay / 1000}s`);
    setTimeout(() => {
      if (!this.watching || this.closed) return;
      this.syncAll().catch((e) => {
        this.lastError = (e as Error).message;
        if (!this.client) this.scheduleReconnect();
      });
    }, delay).unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.watching = false;
    if (this.timer) clearInterval(this.timer);
    if (this.idleDebounce) clearTimeout(this.idleDebounce);
    const c = this.client;
    this.client = null;
    if (c) await c.logout().catch(() => c.close());
  }
}

/** Must match the key format built by Store.localUids. */
function flagsKey(f: MessageFlags): string {
  return `${+f.seen}${+f.flagged}${+f.answered}${+f.draft}|${JSON.stringify(f.keywords)}`;
}
