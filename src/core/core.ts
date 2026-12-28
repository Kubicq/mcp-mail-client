import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { Database } from './db/database.js';
import { Store } from './store.js';
import { AiStore, type Annotation, type AnnotationPatch } from './ai-store.js';
import { Agent } from './agent.js';
import { PlaybookStore, ruleMatches, extList, UNSAFE_EXT, type MatchableMessage, type Rule, type RuleInput } from './playbook.js';
import { stripQuoted } from './extract.js';
import { HabitStore, actionFor, type RecordedAction } from './habits.js';
import { RemoteImageStore, type RemoteImagePermission } from './remote-images.js';
import { ShortcutStore, type ShortcutSettings } from './shortcuts.js';
import { AvatarStore } from './avatars.js';
import type { LogoFinder } from './logo-finder.js';
import { discoverAccount, type DiscoverDeps, type DiscoveredConfig } from './discover.js';
import { AccountSession, imapFlagNames } from './imap/session.js';
import { secretKey, type SecretStore } from './secrets.js';
import { defaultSecretStore } from './winSafeStorage.js';
import { buildRaw, extractSignatureHtml, plainSignature, smtpSend, smtpVerify } from './smtp/compose.js';
import type {
  Account,
  AttachmentInfo,
  MessageSummary,
  AccountSettings,
  AiPolicy,
  Change,
  Folder,
  MessageDetail,
  MessageFlags,
  NewAccountInput,
  SearchQuery,
  SearchResult,
  SendInput,
  SendResult,
  SyncReport,
  Unsubscribe,
  UnsubscribeStatus,
} from './types.js';

export const DEFAULT_SETTINGS: AccountSettings = {
  initialSyncDays: 90,
  syncIntervalMinutes: 5,
  maxBodyBytes: 2 * 1024 * 1024,
  saveSentCopy: true,
  syncFolders: 'all',
};

export const DEFAULT_AI_POLICY: AiPolicy = {
  level: 'draft',
  allowMove: true,
  allowTrash: true,
  allowPermanentDelete: false,
};

/** The part of an account's settings shared between computers. */
export interface SharedAccountPrefs {
  aiPolicy: AiPolicy;
  signature: string;
  signatureHtml?: string;
  messageFormat?: 'html' | 'text';
  trashRetentionDays?: number;
}

export function sharedPrefs(a: Account): SharedAccountPrefs {
  return {
    aiPolicy: { level: a.aiPolicy.level, allowMove: a.aiPolicy.allowMove, allowTrash: a.aiPolicy.allowTrash, allowPermanentDelete: a.aiPolicy.allowPermanentDelete },
    signature: a.signature ?? '',
    signatureHtml: a.settings.signatureHtml,
    messageFormat: a.settings.messageFormat,
    trashRetentionDays: a.settings.trashRetentionDays,
  };
}

/**
 * Write a file into a folder under a safe name (slashes and characters Windows refuses become "_"). A file with
 * the same name and content already there: nothing is written (null). The same name, other content:
 * "name (2).pdf", "name (3).pdf", … Never overwrites anything.
 */
export async function writeUnique(dir: string, name: string, content: Buffer): Promise<string | null> {
  const clean =
    name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 180) || 'priloha';
  const ext = extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const path = join(dir, n === 1 ? clean : `${stem} (${n})${ext}`);
    const old = await readFile(path).catch(() => null);
    if (old) {
      if (old.equals(content)) return null;
      continue;
    }
    try {
      // "wx": fails if another computer or process created the file in the meantime.
      await writeFile(path, content, { flag: 'wx' });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        n--;
        continue;
      }
      throw e;
    }
  }
  throw new Error(`Too many files named ${clean}`);
}

/** The (first) address of a mailto: link, lower case. */
const mailtoAddress = (mailto: string) => {
  const raw = mailto.replace(/^mailto:/i, '').split(/[?,]/)[0]!;
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
};

export function defaultDataDir(): string {
  if (process.env['EMAILAPP_DATA_DIR']) return process.env['EMAILAPP_DATA_DIR'];
  const base = process.platform === 'win32' ? (process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming')) : join(homedir(), '.local', 'share');
  return join(base, 'emailApp');
}

export interface CoreOptions {
  dataDir?: string;
  /** Override where passwords are kept (Electron passes a safeStorage-backed store). */
  secrets?: SecretStore;
  /** Override network lookups used by server autodiscovery (tests). */
  discover?: Partial<DiscoverDeps>;
  log?: (msg: string, extra?: unknown) => void;
  /** Company logo lookup (tests replace it; default: BIMI and the website icon). */
  logoFinder?: LogoFinder;
}

export interface CoreEvents {
  change: [Change];
}

export type FlagChange = Partial<Pick<MessageFlags, 'seen' | 'flagged' | 'answered' | 'draft'>> & {
  addKeywords?: string[];
  removeKeywords?: string[];
};

/**
 * The email engine. One instance per process; the CLI, the MCP server and the desktop UI all talk to
 * this class only. Every mutation goes to the IMAP server first and the local cache follows, and
 * every change lands in the change feed (`changesSince`) and is emitted as a `change` event.
 */
export class EmailCore extends EventEmitter<CoreEvents> {
  readonly store: Store;
  /** Audit log, approval queue, annotations and derived views (contacts, unanswered threads). */
  readonly ai: AiStore;
  /** Guidelines for the AI, mail rules, AI proposals and their history. */
  readonly playbook: PlaybookStore;
  /** What the user does with inbox mail (local only) and the rules it suggests. */
  readonly habits: HabitStore;
  /** Messages and senders whose remote images the user allowed. */
  readonly remoteImages: RemoteImageStore;
  readonly shortcuts: ShortcutStore;
  /** Pictures of senders: the user's own and automatically found company logos. */
  readonly avatars: AvatarStore;
  readonly dataDir: string;
  private secrets: SecretStore;
  private sessions = new Map<string, AccountSession>();
  private log: (msg: string, extra?: unknown) => void;
  private discoverDeps: Partial<DiscoverDeps>;

  constructor(opts: CoreOptions = {}) {
    super();
    this.dataDir = opts.dataDir ?? defaultDataDir();
    const db = new Database(join(this.dataDir, 'mail.db'));
    this.store = new Store(db);
    this.ai = new AiStore(db);
    this.playbook = new PlaybookStore(db);
    this.habits = new HabitStore(db);
    this.habits.purge();
    this.remoteImages = new RemoteImageStore(db);
    this.shortcuts = new ShortcutStore(db);
    this.avatars = new AvatarStore(db, {
      finder: opts.logoFinder,
      onChange: (auto) => this.emit('change', this.store.recordChange('settings.updated', null, 'avatars', { avatars: true, auto })),
    });
    this.secrets = opts.secrets ?? defaultSecretStore(this.dataDir);
    this.log = opts.log ?? (() => undefined);
    this.discoverDeps = opts.discover ?? {};
  }

  /** Look up IMAP/SMTP settings for an email address. Null when nothing was found. */
  discover(email: string): Promise<DiscoveredConfig | null> {
    return discoverAccount(email, { log: (m) => this.log(m), ...this.discoverDeps });
  }

  // --------------------------------------------------------------- accounts

  listAccounts(): Account[] {
    return this.store.listAccounts();
  }

  getAccount(id: string): Account {
    const a = this.store.getAccount(id);
    if (!a) throw new Error(`Unknown account "${id}"`);
    return a;
  }

  private session(accountId: string): AccountSession {
    let s = this.sessions.get(accountId);
    if (!s) {
      const account = this.getAccount(accountId);
      s = new AccountSession(account, {
        store: this.store,
        getPassword: async () => {
          const p = await this.secrets.get(secretKey(accountId, 'imap'));
          if (!p) throw new Error(`No IMAP password stored for account ${accountId}`);
          return p;
        },
        onChange: (c) => this.emit('change', c),
        onNewMessages: (folder, ids) => {
          if (folder.specialUse === 'inbox') void this.applyRules(ids).catch((e) => this.log('rules failed', (e as Error).message));
          else if (!['sent', 'drafts', 'trash', 'junk', 'all', 'flagged'].includes(folder.specialUse ?? ''))
            void this.saveAttachmentsForNew(ids).catch((e) => this.log('saving attachments failed', (e as Error).message));
        },
        onReceipts: (folder, ids) => {
          // Recorded in the receipts table, so the pill stays: the message itself goes to the trash.
          if (folder.specialUse === 'trash') return;
          void this.trash(ids).catch((e) => this.log('moving receipts to trash failed', (e as Error).message));
        },
        log: this.log,
      });
      this.sessions.set(accountId, s);
    }
    return s;
  }

  /**
   * Create an account. Without imap/smtp the settings are discovered from the address. Credentials are
   * verified against both servers before anything is saved; if the full address is rejected as user
   * name, the local part is tried too.
   */
  async addAccount(input: NewAccountInput, opts: { skipVerify?: boolean } = {}): Promise<Account & { discoveredVia?: string }> {
    const email = input.email.trim().toLowerCase();
    let imap = input.imap;
    let smtp = input.smtp;
    let discoveredVia: string | undefined;
    if (!imap || !smtp) {
      const found = await this.discover(email);
      if (!found) {
        throw new Error(`Nastavení serverů pro ${email.split('@')[1]} se nepodařilo zjistit automaticky (autoconfig, DNS SRV, ISPDB ani běžné adresy). Zadejte servery ručně.`);
      }
      imap = imap ?? found.imap;
      smtp = smtp ?? found.smtp;
      discoveredVia = found.source;
    }
    const id = `acc_${randomBytes(4).toString('hex')}`;
    const account: Account = {
      id,
      name: input.name || email,
      email,
      displayName: input.displayName ?? '',
      imap,
      smtp,
      signature: input.signature ?? '',
      syncEnabled: true,
      settings: { ...DEFAULT_SETTINGS, ...input.settings },
      aiPolicy: { ...DEFAULT_AI_POLICY, ...input.aiPolicy },
      createdAt: new Date().toISOString(),
    };
    const smtpPassword = input.smtpPassword ?? input.imapPassword;
    if (!opts.skipVerify) {
      const where = discoveredVia ? ` (servery zjištěny přes ${discoveredVia}: ${imap.host}:${imap.port}, ${smtp.host}:${smtp.port})` : '';
      const tryImap = async (user: string) => {
        const probe = new AccountSession({ ...account, imap: { ...account.imap, user } }, {
          store: this.store,
          getPassword: async () => input.imapPassword,
          onChange: () => undefined,
        });
        const r = await probe.test();
        await probe.close();
        return r;
      };
      let imapOk = await tryImap(account.imap.user);
      const local = email.split('@')[0]!;
      if (!imapOk.ok && account.imap.user === email) {
        const retry = await tryImap(local);
        if (retry.ok) {
          imapOk = retry;
          account.imap = { ...account.imap, user: local };
          if (account.smtp.user === email) account.smtp = { ...account.smtp, user: local };
        }
      }
      if (!imapOk.ok) throw new Error(`Přihlášení k IMAP selhalo: ${imapOk.error}${where}`);
      const smtpOk = await smtpVerify(account, smtpPassword);
      if (!smtpOk.ok) throw new Error(`Přihlášení k SMTP selhalo: ${smtpOk.error}${where}`);
    }
    await this.secrets.set(secretKey(id, 'imap'), input.imapPassword);
    await this.secrets.set(secretKey(id, 'smtp'), smtpPassword);
    this.store.saveAccount(account);
    this.emit('change', this.store.recordChange('account.added', id, id, { email: account.email }));
    return { ...account, discoveredVia };
  }

  async updateAccount(
    id: string,
    patch: Partial<Omit<Account, 'id' | 'createdAt' | 'settings' | 'aiPolicy'>> & {
      settings?: Partial<AccountSettings>;
      aiPolicy?: Partial<AiPolicy>;
      imapPassword?: string;
      smtpPassword?: string;
    },
  ): Promise<Account> {
    const cur = this.getAccount(id);
    const { imapPassword, smtpPassword, settings, aiPolicy, ...rest } = patch;
    const next: Account = {
      ...cur,
      ...rest,
      id,
      createdAt: cur.createdAt,
      settings: { ...cur.settings, ...settings },
      aiPolicy: { ...cur.aiPolicy, ...aiPolicy },
    };
    if (imapPassword) await this.secrets.set(secretKey(id, 'imap'), imapPassword);
    if (smtpPassword) await this.secrets.set(secretKey(id, 'smtp'), smtpPassword);
    this.store.saveAccount(next);
    if (JSON.stringify(sharedPrefs(cur)) !== JSON.stringify(sharedPrefs(next))) this.store.touchPrefs(id, new Date().toISOString());
    // Connection settings may have changed: drop the live session, it is recreated on demand.
    const s = this.sessions.get(id);
    if (s) {
      const wasWatching = s.connected;
      await s.close();
      this.sessions.delete(id);
      if (wasWatching && next.syncEnabled) this.session(id).startWatching();
    }
    this.emit('change', this.store.recordChange('account.updated', id, id, {}));
    return next;
  }

  /**
   * Apply the shared part of an account's settings as another computer has it (synchronization).
   * Only AI permissions, signatures, message format and trash retention: no servers, no passwords.
   */
  applySharedPrefs(id: string, prefs: SharedAccountPrefs, updatedAt: string): void {
    const cur = this.getAccount(id);
    const next: Account = {
      ...cur,
      signature: prefs.signature ?? cur.signature,
      aiPolicy: { ...cur.aiPolicy, ...prefs.aiPolicy },
      settings: { ...cur.settings, trashRetentionDays: prefs.trashRetentionDays, messageFormat: prefs.messageFormat, signatureHtml: prefs.signatureHtml },
    };
    this.store.saveAccount(next);
    this.store.touchPrefs(id, updatedAt);
    this.emit('change', this.store.recordChange('account.updated', id, id, { sync: true }));
  }

  /** The account's passwords (for handing it over to the user's other computers, sealed). */
  async accountPasswords(id: string): Promise<{ imap: string; smtp: string }> {
    const imap = (await this.secrets.get(secretKey(id, 'imap'))) ?? '';
    return { imap, smtp: (await this.secrets.get(secretKey(id, 'smtp'))) ?? imap };
  }

  /** App-level secrets (e.g. the sync password), kept in the same protected store as passwords. */
  getSecret(key: string): Promise<string | undefined> {
    return this.secrets.get(`app:${key}`);
  }
  async setSecret(key: string, value: string | null): Promise<void> {
    if (value) await this.secrets.set(`app:${key}`, value);
    else await this.secrets.delete(`app:${key}`);
  }

  async removeAccount(id: string): Promise<void> {
    this.getAccount(id);
    await this.sessions.get(id)?.close();
    this.sessions.delete(id);
    this.store.deleteAccount(id);
    await this.secrets.delete(secretKey(id, 'imap'));
    await this.secrets.delete(secretKey(id, 'smtp'));
    this.emit('change', this.store.recordChange('account.removed', id, id, {}));
  }

  async testAccount(id: string): Promise<{ imap: { ok: boolean; error?: string }; smtp: { ok: boolean; error?: string } }> {
    const imap = await this.session(id).test();
    const pass = (await this.secrets.get(secretKey(id, 'smtp'))) ?? '';
    const smtp = await smtpVerify(this.getAccount(id), pass);
    return { imap: imap.ok ? { ok: true } : { ok: false, error: imap.error }, smtp };
  }

  accountStatus(id: string) {
    const s = this.sessions.get(id);
    return {
      accountId: id,
      connected: s?.connected ?? false,
      lastSync: s?.lastSync ?? null,
      lastError: s?.lastError ?? null,
    };
  }

  // ------------------------------------------------------------------- sync

  async sync(accountId?: string): Promise<SyncReport[]> {
    const ids = accountId ? [accountId] : this.listAccounts().filter((a) => a.syncEnabled).map((a) => a.id);
    const out: SyncReport[] = [];
    for (const id of ids) out.push(await this.session(id).syncAll());
    return out;
  }

  /** Start background sync (IDLE + interval) for all enabled accounts. */
  startSync(): void {
    for (const a of this.listAccounts()) if (a.syncEnabled) this.session(a.id).startWatching();
    // Empty old trash: shortly after start (first sync done), then every hour.
    if (!this.trashTimer) {
      const run = () => void this.purgeTrash().catch((e) => this.log('trash purge failed', (e as Error).message));
      this.trashFirstRun = setTimeout(run, 60_000);
      this.trashFirstRun.unref?.();
      this.trashTimer = setInterval(run, 60 * 60_000);
      this.trashTimer.unref?.();
    }
    // Mail downloaded before unsubscribe links were looked for: a batch at a time, in the background.
    if (!this.unsubTimer) {
      const step = () => {
        let n = 0;
        try {
          n = this.store.backfillUnsubscribe() + this.store.backfillTracking();
        } catch (e) {
          this.log('unsubscribe backfill failed', (e as Error).message);
        }
        this.unsubTimer = n ? setTimeout(step, 50) : null;
        this.unsubTimer?.unref?.();
      };
      this.unsubTimer = setTimeout(step, 5_000);
      this.unsubTimer.unref?.();
    }
  }

  private unsubTimer: NodeJS.Timeout | null = null;

  /**
   * How to unsubscribe from the newsletter a message came from. Mail downloaded before the header was
   * looked at has only the link from its text: ask the server, the sender may support one click.
   */
  async unsubscribeInfo(id: number): Promise<Unsubscribe | null> {
    const m = this.store.getSummary(id);
    if (!m) throw new Error(`Message ${id} not found`);
    if (!m.unsubscribe?.fromBody) return m.unsubscribe;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<null>((r) => (timer = setTimeout(() => r(null), 6_000)));
      const u = await Promise.race([this.session(m.accountId).fetchUnsubscribe(id), timeout]);
      // A header with only a mail address is no better than the page found in the text.
      if (!u?.url) return m.unsubscribe;
      this.store.setUnsubscribe(id, u);
      return u;
    } catch (e) {
      this.log('reading the unsubscribe header failed', (e as Error).message);
      return m.unsubscribe;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One-click unsubscribe (RFC 8058): a POST that must be answered directly. A redirect to a page is not
   * taken as success (the page may only ask "really?"); 307/308 repeat the POST elsewhere, so they are followed.
   */
  private async oneClick(address: string): Promise<{ ok: boolean; detail: string }> {
    let url = address;
    try {
      for (let hop = 0; hop < 4; hop++) {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
          redirect: 'manual',
          signal: AbortSignal.timeout(20_000),
        });
        void r.body?.cancel().catch(() => undefined);
        const next = r.headers.get('location');
        if ((r.status === 307 || r.status === 308) && next) {
          const to = new URL(next, url);
          if (to.protocol !== new URL(url).protocol) return { ok: false, detail: `HTTP ${r.status}` };
          url = to.href;
          continue;
        }
        return { ok: r.ok, detail: `HTTP ${r.status}` };
      }
      return { ok: false, detail: 'příliš mnoho přesměrování' };
    } catch (e) {
      return { ok: false, detail: (e as Error).name === 'TimeoutError' ? 'server neodpověděl' : 'spojení selhalo' };
    }
  }

  /**
   * Unsubscribe from the newsletter a message came from. With one-click support it is done here by one
   * POST; otherwise the caller opens the returned web page or writes to the mailto address. Either way
   * it is remembered, so the list can show whether it worked.
   */
  async unsubscribe(id: number): Promise<{ done: true; url: string } | { open: string; refused?: boolean } | { mailto: string; accountId: string }> {
    const m = this.store.getSummary(id);
    if (!m) throw new Error(`Message ${id} not found`);
    const u = m.unsubscribe;
    if (!u) throw new Error('U této zprávy není odkaz na odhlášení odběru');
    const save = (method: UnsubscribeStatus['method'], state: 'done' | 'pending', target: string, detail = '') => {
      if (!m.from) return;
      this.store.saveUnsubscribed(m.accountId, m.from.address, { method, state, target, detail });
      this.unsubscribedChanged(m);
    };
    if (u.oneClick && u.url) {
      const r = await this.oneClick(u.url);
      if (r.ok) {
        save('oneClick', 'done', u.url, r.detail);
        return { done: true, url: u.url };
      }
      this.log('one-click unsubscribe not confirmed', r.detail);
      save('page', 'pending', u.url, r.detail);
      return { open: u.url, refused: true };
    }
    if (u.url) {
      save('page', 'pending', u.url);
      return { open: u.url };
    }
    save('mail', 'pending', mailtoAddress(u.mailto!));
    return { mailto: u.mailto!, accountId: m.accountId };
  }

  /** The user says the unsubscribe is finished, or wants its record forgotten. */
  setUnsubscribed(id: number, what: 'done' | 'forget'): void {
    const m = this.store.getSummary(id);
    if (!m?.from) throw new Error(`Message ${id} not found`);
    if (what === 'done') this.store.finishUnsubscribed(m.accountId, m.from.address);
    else this.store.forgetUnsubscribed(m.accountId, m.from.address);
    this.unsubscribedChanged(m);
  }

  private unsubscribedChanged(m: MessageSummary): void {
    this.emit('change', this.store.recordChange('message.updated', m.accountId, m.id, { unsubscribed: true }));
  }

  private trashTimer: NodeJS.Timeout | null = null;
  private trashFirstRun: NodeJS.Timeout | null = null;

  /**
   * Permanently delete messages that have been in an account's Trash longer than its
   * `trashRetentionDays` (counted from when they entered the Trash, not from their date).
   */
  async purgeTrash(accountId?: string): Promise<{ accountId: string; deleted: number }[]> {
    this.habits.purge();
    const out: { accountId: string; deleted: number }[] = [];
    for (const a of this.listAccounts()) {
      if (accountId && a.id !== accountId) continue;
      const days = a.settings.trashRetentionDays ?? 0;
      if (days <= 0) continue;
      const trash = this.store.getFolder(a.id, 'trash');
      if (!trash) continue;
      const ids = this.store.idsInFolderSince(trash.id, new Date(Date.now() - days * 86400_000).toISOString());
      if (!ids.length) continue;
      await new Agent(this, 'user', `automatické mazání koše (${days} dní)`).deletePermanently(ids);
      out.push({ accountId: a.id, deleted: ids.length });
    }
    return out;
  }

  /** "Vysypat koš": permanently delete everything in an account's Trash. */
  async emptyTrash(accountId: string): Promise<number> {
    const trash = this.store.getFolder(accountId, 'trash');
    if (!trash) throw new Error('Účet nemá složku Koš');
    const ids = this.store.idsInFolderSince(trash.id);
    if (ids.length) await new Agent(this, 'user', 'vysypání koše').deletePermanently(ids);
    return ids.length;
  }

  async close(): Promise<void> {
    this.avatars.close();
    if (this.trashTimer) clearInterval(this.trashTimer);
    if (this.trashFirstRun) clearTimeout(this.trashFirstRun);
    if (this.unsubTimer) clearTimeout(this.unsubTimer);
    this.unsubTimer = null;
    this.trashTimer = this.trashFirstRun = null;
    await Promise.all([...this.sessions.values()].map((s) => s.close()));
    this.sessions.clear();
    this.store.db.close();
  }

  // ---------------------------------------------------------------- reading

  listFolders(accountId: string): Folder[] {
    this.getAccount(accountId);
    return this.store.listFolders(accountId);
  }

  search(q: SearchQuery): SearchResult {
    return this.store.search(q);
  }

  /** Tags in use (hidden system keywords such as NonJunk left out), with message counts. */
  listTags(accountId?: string) {
    return this.store.listTags(accountId);
  }

  /** Full message; downloads the body on demand if the sync skipped it. */
  async getMessage(id: number): Promise<MessageDetail> {
    let d = this.store.getDetail(id);
    if (!d) throw new Error(`Message ${id} not found`);
    if (!d.bodyAvailable) {
      await this.session(d.accountId).fetchBody(id);
      d = this.store.getDetail(id)!;
    }
    return d;
  }

  async getThread(id: number | string): Promise<MessageDetail[]> {
    const threadId = typeof id === 'number' ? this.store.getSummary(id)?.threadId : id;
    if (!threadId) throw new Error(`Thread for ${id} not found`);
    const { messages } = this.store.search({ threadId, order: 'oldest', limit: 500 });
    return Promise.all(messages.map((m) => this.getMessage(m.id)));
  }

  /**
   * The message source as text, for showing it. 8-bit parts that are not UTF-8 are read as Latin-1
   * so nothing is lost; `truncated` when the source is bigger than `maxBytes` (only the start is given).
   */
  async messageSource(id: number, maxBytes = 5 * 1024 * 1024): Promise<{ source: string; size: number; truncated: boolean }> {
    const loc = this.store.getLocation(id);
    if (!loc) throw new Error(`Message ${id} not found`);
    const raw = await this.session(loc.accountId).fetchSource(id);
    const part = raw.length > maxBytes ? raw.subarray(0, maxBytes) : raw;
    let source: string;
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(part);
    } catch {
      source = part.toString('latin1');
    }
    return { source, size: raw.length, truncated: raw.length > maxBytes };
  }

  async getAttachment(attachmentId: number): Promise<{ filename: string; contentType: string; content: Buffer }> {
    const a = this.store.getAttachment(attachmentId);
    if (!a) throw new Error(`Attachment ${attachmentId} not found`);
    const loc = this.store.getLocation(a.messageId)!;
    const content = await this.session(loc.accountId).downloadPart(a.messageId, a.partId);
    return { filename: a.filename, contentType: a.contentType, content };
  }

  /**
   * The HTML body with its embedded pictures (`<img src="cid:…">`, parts of the message itself, e.g. a
   * logo or a QR code for payment) turned into data: URLs, so the sandboxed viewer can show them.
   * Only image parts, at most 3 MB each; remembered for the last few messages.
   */
  async htmlWithInlineImages(m: { id: number; html: string | null; attachments: AttachmentInfo[] }): Promise<string | null> {
    if (!m.html || !/\bcid:/i.test(m.html)) return m.html;
    const cached = this.inlineCache.get(m.id);
    if (cached) return cached;
    const byCid = new Map(m.attachments.filter((a) => a.contentId && a.contentType.toLowerCase().startsWith('image/') && a.size <= 3_000_000).map((a) => [a.contentId!.toLowerCase(), a]));
    const wanted = new Set<string>();
    for (const [, raw] of m.html.matchAll(/cid:([^"'\s)>]+)/gi)) {
      const id = decodeURIComponent(raw!).replace(/^<|>$/g, '').toLowerCase();
      if (byCid.has(id)) wanted.add(id);
    }
    const urls = new Map<string, string>();
    for (const id of wanted) {
      const a = byCid.get(id)!;
      try {
        // The account's IMAP connection may be busy (a long sync): give up rather than wait forever.
        const file = await Promise.race([
          this.getAttachment(a.id),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 30_000).unref?.()),
        ]);
        urls.set(id, `data:${a.contentType.toLowerCase()};base64,${file.content.toString('base64')}`);
      } catch (e) {
        this.log(`inline image ${a.filename} failed`, (e as Error).message);
      }
    }
    const html = m.html.replace(/cid:([^"'\s)>]+)/gi, (all, raw: string) => urls.get(decodeURIComponent(raw).replace(/^<|>$/g, '').toLowerCase()) ?? all);
    if (urls.size === wanted.size) this.inlineCache.set(m.id, html);
    if (this.inlineCache.size > 20) this.inlineCache.delete(this.inlineCache.keys().next().value!);
    return html;
  }
  private inlineCache = new Map<number, string>();

  changesSince(cursor: number, opts?: { accountId?: string; limit?: number }) {
    return this.store.changesSince(cursor, opts);
  }

  // ---------------------------------------------------------------- actions

  /** Split ids by account (a bulk action may span accounts). */
  private byAccount(ids: number[]): Map<string, number[]> {
    const m = new Map<string, number[]>();
    for (const id of ids) {
      const loc = this.store.getLocation(id);
      if (!loc) throw new Error(`Message ${id} not found`);
      m.set(loc.accountId, [...(m.get(loc.accountId) ?? []), id]);
    }
    return m;
  }

  async setFlags(ids: number[], change: FlagChange): Promise<void> {
    const add = [
      ...imapFlagNames(Object.fromEntries(Object.entries(change).filter(([, v]) => v === true))),
      ...(change.addKeywords ?? []),
    ];
    const remove = [
      ...imapFlagNames(
        Object.fromEntries(
          Object.entries(change)
            .filter(([, v]) => v === false)
            .map(([k]) => [k, true]),
        ),
      ),
      ...(change.removeKeywords ?? []),
    ];
    for (const [acc, list] of this.byAccount(ids)) await this.session(acc).updateFlags(list, add, remove);
  }

  async move(ids: number[], folder: string): Promise<void> {
    for (const [acc, list] of this.byAccount(ids)) await this.session(acc).move(list, folder);
  }

  private async moveToSpecial(ids: number[], use: 'trash' | 'archive' | 'junk'): Promise<void> {
    for (const [acc, list] of this.byAccount(ids)) {
      const f = this.store.getFolder(acc, use);
      if (!f) throw new Error(`Account ${acc} has no ${use} folder`);
      await this.session(acc).move(list, f.path);
    }
  }

  trash(ids: number[]) {
    return this.moveToSpecial(ids, 'trash');
  }

  archive(ids: number[]) {
    return this.moveToSpecial(ids, 'archive');
  }

  markJunk(ids: number[]) {
    return this.moveToSpecial(ids, 'junk');
  }

  async deletePermanently(ids: number[]): Promise<void> {
    for (const [acc, list] of this.byAccount(ids)) await this.session(acc).expunge(list);
  }

  createFolder(accountId: string, path: string) {
    return this.session(accountId).createFolder(path);
  }

  /** Rename a folder (with its subfolders); mail rules that move mail there follow the new name. */
  async renameFolder(accountId: string, path: string, newPath: string) {
    const d = this.store.getFolder(accountId, path)?.delimiter ?? '/';
    await this.session(accountId).renameFolder(path, newPath);
    const rename = (p: string) => (p === path || p.startsWith(path + d) ? newPath + p.slice(path.length) : p);
    const acc = this.listAccounts().find((a) => a.id === accountId);
    const sel = acc?.settings.syncFolders;
    if (acc && Array.isArray(sel) && sel.some((p) => rename(p) !== p)) await this.updateAccount(accountId, { settings: { ...acc.settings, syncFolders: sel.map(rename) } });
    for (const r of this.playbook.listRules()) {
      if (r.accountId && r.accountId !== accountId) continue;
      let changed = false;
      const actions = r.actions.map((a) => {
        if (a.type !== 'move' || rename(a.folder) === a.folder) return a;
        changed = true;
        return { ...a, folder: rename(a.folder) };
      });
      if (changed) this.playbook.updateRule(r.id, { actions }, 'user');
    }
  }

  deleteFolder(accountId: string, path: string) {
    return this.session(accountId).deleteFolder(path);
  }

  // ---------------------------------------------------------------- sending

  private async original(input: Pick<SendInput, 'replyToMessageId'>): Promise<MessageDetail | undefined> {
    return input.replyToMessageId ? this.getMessage(input.replyToMessageId) : undefined;
  }

  async send(input: SendInput): Promise<SendResult> {
    const account = this.getAccount(input.accountId);
    if (!input.to.length && !input.cc?.length && !input.bcc?.length) throw new Error('No recipients');
    const original = await this.original(input);
    const built = await buildRaw(account, input, original);
    const pass = await this.secrets.get(secretKey(account.id, 'smtp'));
    if (!pass) throw new Error(`No SMTP password stored for account ${account.id}`);
    const r = await smtpSend(account, pass, built.wire, built.envelope, {
      deliveryReceipt: input.requestDeliveryReceipt,
      envid: built.messageId,
    });

    let savedToSent = false;
    if (account.settings.saveSentCopy) {
      const sent = this.store.getFolder(account.id, 'sent');
      if (sent) {
        try {
          await this.session(account.id).append(sent.path, built.raw, ['\\Seen']);
          savedToSent = true;
        } catch (e) {
          this.log('saving Sent copy failed', (e as Error).message);
        }
      }
    }
    if (this.store.finishUnsubscribedByMail(account.id, built.envelope.to))
      this.emit('change', this.store.recordChange('message.updated', account.id, built.messageId, { unsubscribed: true }));
    if (original) await this.setFlags([original.id], { answered: true }).catch(() => undefined);
    this.emit(
      'change',
      this.store.recordChange('message.sent', account.id, built.messageId, { subject: input.subject, to: built.envelope.to }),
    );
    return { messageId: built.messageId, accepted: r.accepted, rejected: r.rejected, savedToSent };
  }

  /** Save a draft into the account's Drafts folder on the server. */
  async saveDraft(input: SendInput): Promise<{ messageId: string; folder: string }> {
    const account = this.getAccount(input.accountId);
    const drafts = this.store.getFolder(account.id, 'drafts');
    if (!drafts) throw new Error(`Account ${account.id} has no Drafts folder`);
    const built = await buildRaw(account, input, await this.original(input));
    await this.session(account.id).append(drafts.path, built.raw, ['\\Draft', '\\Seen']);
    return { messageId: built.messageId, folder: drafts.path };
  }

  /** Is this message in its account's Drafts folder? */
  isDraft(id: number): boolean {
    const s = this.store.getSummary(id);
    return !!s && s.folderSpecialUse === 'drafts';
  }

  /** The HTML signature found in the newest of the account's sent messages that carries a marked one. */
  async signatureFromSent(accountId: string): Promise<string | null> {
    const sent = this.store.search({ accountId, folder: 'sent', limit: 30 }).messages;
    for (const s of sent) {
      const d = await this.getMessage(s.id).catch(() => null);
      const sig = d?.html ? extractSignatureHtml(d.html) : null;
      if (sig) return sig;
    }
    return null;
  }

  /**
   * A saved draft as a SendInput, to edit and then send or save again: recipients, subject, text, the
   * attachments (downloaded) and the message it replies to, so threading survives. The account signature
   * that saving added is taken out, so it is not added twice.
   */
  async draftInput(id: number): Promise<SendInput> {
    if (!this.isDraft(id)) throw new Error(`Message ${id} is not a draft`);
    const d = await this.getMessage(id);
    const account = this.getAccount(d.accountId);
    // Take off the signature saving added (it sits before the quoted original, if any): it is added again on save/send.
    let text = d.text.replace(/\r\n/g, '\n');
    const sig = plainSignature(account).replace(/\r\n/g, '\n');
    if (sig.trim()) {
      const block = `\n\n-- \n${sig}`;
      const at = text.indexOf(block);
      // a draft written elsewhere may carry a different signature: then the text is left as it is
      if (at >= 0) text = text.slice(0, at) + text.slice(at + block.length);
    }
    const attachments: NonNullable<SendInput['attachments']> = [];
    for (const a of d.attachments.filter((x) => !x.inline)) {
      const file = await this.getAttachment(a.id);
      attachments.push({ filename: file.filename, contentType: file.contentType, content: file.content.toString('base64'), encoding: 'base64' });
    }
    const replyTo = d.inReplyTo ? this.store.findByMessageId(d.accountId, d.inReplyTo) : undefined;
    return {
      accountId: d.accountId,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
      text,
      replyToMessageId: replyTo,
      attachments,
    };
  }

  // ------------------------------------------------------- reply / forward

  private isMe(accountId: string, address: string): boolean {
    return this.getAccount(accountId).email === address.toLowerCase();
  }

  /**
   * Prefill a reply: recipients (Reply-To aware, reply-all minus yourself), "Re:" subject and an
   * optional quote of the original. Returns a SendInput the caller can adjust and send or save.
   */
  async replyInput(
    messageId: number,
    opts: { replyAll?: boolean; text?: string; html?: string; quote?: boolean } = {},
  ): Promise<SendInput> {
    const o = await this.getMessage(messageId);
    const fromMe = !!o.from && this.isMe(o.accountId, o.from.address);
    const primary = fromMe ? o.to : o.replyTo.length ? o.replyTo : o.from ? [o.from] : [];
    const seen = new Set(primary.map((a) => a.address));
    const cc = opts.replyAll
      ? [...(fromMe ? [] : o.to), ...o.cc].filter((a) => {
          if (seen.has(a.address) || this.isMe(o.accountId, a.address)) return false;
          seen.add(a.address);
          return true;
        })
      : [];
    const subject = /^(re|odp|aw|sv):/i.test(o.subject) ? o.subject : `Re: ${o.subject}`;
    let text = opts.text ?? '';
    if (opts.quote !== false) {
      const who = o.from ? (o.from.name ? `${o.from.name} <${o.from.address}>` : o.from.address) : '';
      const quoted = stripQuoted(o.text)
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
      text = `${text}\n\nDne ${new Date(o.date).toLocaleString('cs-CZ')} ${who} napsal(a):\n${quoted}`;
    }
    return { accountId: o.accountId, to: primary, cc, subject, text, html: opts.html, replyToMessageId: o.id };
  }

  /** Prefill a forward, including the original attachments (downloaded from the server). */
  async forwardInput(
    messageId: number,
    to: SendInput['to'],
    opts: { text?: string; includeAttachments?: boolean; accountId?: string } = {},
  ): Promise<SendInput> {
    const o = await this.getMessage(messageId);
    const subject = /^(fwd?|pd|tr):/i.test(o.subject) ? o.subject : `Fwd: ${o.subject}`;
    const header = [
      '---------- Přeposlaná zpráva ----------',
      `Od: ${o.from ? `${o.from.name} <${o.from.address}>` : ''}`,
      `Datum: ${new Date(o.date).toLocaleString('cs-CZ')}`,
      `Předmět: ${o.subject}`,
      `Komu: ${o.to.map((a) => a.address).join(', ')}`,
    ].join('\n');
    const attachments: NonNullable<SendInput['attachments']> = [];
    if (opts.includeAttachments !== false) {
      for (const a of o.attachments.filter((x) => !x.inline)) {
        const file = await this.getAttachment(a.id);
        attachments.push({ filename: file.filename, contentType: file.contentType, content: file.content.toString('base64'), encoding: 'base64' });
      }
    }
    return {
      accountId: opts.accountId ?? o.accountId,
      to,
      subject,
      text: `${opts.text ?? ''}\n\n${header}\n\n${o.text}`,
      attachments,
    };
  }

  // ----------------------------------------------------------------- habits

  /**
   * Prepare a record of what the user is about to do with some messages (moving, deleting, starring);
   * call the returned function once the action succeeded. Moving a message back to the inbox or out
   * of the trash cancels its recent records. Only the desktop UI calls this, so rules and the AI
   * never count as the user's habits.
   */
  noteUserAction(ids: number[], change: { move?: string; flagged?: boolean; deleted?: boolean }): () => void {
    const records: RecordedAction[] = [];
    const undo: number[] = [];
    const unflag: number[] = [];
    for (const id of ids) {
      const s = this.store.getSummary(id);
      if (!s) continue;
      if (change.flagged === true) {
        const r = actionFor(s, 'flag', 'flag');
        if (r) records.push(r);
      } else if (change.flagged === false) unflag.push(id);
      if (change.deleted) {
        const r = actionFor(s, 'move', 'trash');
        if (r) records.push(r);
      }
      if (change.move) {
        const dest = this.store.getFolder(s.accountId, change.move);
        if (!dest) continue;
        const su = dest.specialUse;
        if (su === 'inbox' || (s.folderSpecialUse === 'trash' && su !== 'trash')) {
          undo.push(id);
          continue;
        }
        const target = su === 'trash' || su === 'archive' || su === 'junk' ? su : su ? null : dest.path;
        const r = target ? actionFor(s, 'move', target) : null;
        if (r) records.push(r);
      }
    }
    return () => {
      try {
        for (const id of undo) this.habits.markUndone(id);
        for (const id of unflag) this.habits.unflag(id);
        for (const r of records) this.habits.record(r);
      } catch (e) {
        this.log('habit record failed', (e as Error).message);
      }
    };
  }

  // ------------------------------------------------------------------ notes

  /** The message a note belongs to: the newest message of its thread, or the message itself. */
  noteMessage(a: Pick<Annotation, 'accountId' | 'scope' | 'key'>): MessageSummary | undefined {
    if (a.scope === 'thread') return this.store.search({ accountId: a.accountId, threadId: a.key, order: 'newest', limit: 1 }).messages[0];
    const id = a.key.startsWith('local:') ? Number(a.key.slice(6)) : this.store.findByMessageId(a.accountId, a.key);
    return id ? this.store.getSummary(id) : undefined;
  }

  /**
   * All notes with their message, for the "Poznámky a úkoly" page. filter: open todos, reminders
   * (soonest first), important (urgent/high); counts are for the filter chips and the sidebar badge.
   */
  notesOverview(filter: 'all' | 'todo' | 'reminders' | 'important' = 'all') {
    const now = new Date().toISOString();
    const all = this.ai.listAnnotations({ limit: 500 });
    const open = (a: Annotation) => !!a.todo && !a.todoDoneAt;
    const important = (a: Annotation) => a.priority === 'urgent' || a.priority === 'high';
    const pick = filter === 'todo' ? all.filter(open) : filter === 'reminders' ? all.filter((a) => a.remindAt) : filter === 'important' ? all.filter(important) : all;
    if (filter === 'reminders') pick.sort((a, b) => (a.remindAt! < b.remindAt! ? -1 : 1));
    else pick.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1));
    const accounts = new Map(this.listAccounts().map((x) => [x.id, x.name]));
    return {
      counts: {
        all: all.length,
        todo: all.filter(open).length,
        reminders: all.filter((a) => a.remindAt).length,
        due: all.filter((a) => a.remindAt && a.remindAt <= now).length,
        important: all.filter(important).length,
      },
      notes: pick.map((a) => {
        const m = this.noteMessage(a);
        return {
          ...a,
          due: !!a.remindAt && a.remindAt <= now,
          accountName: accounts.get(a.accountId) ?? a.accountId,
          messageId: m?.id ?? null,
          subject: m?.subject ?? null,
          from: m?.from ?? null,
          date: m?.date ?? null,
        };
      }),
    };
  }

  /** Change a note from the notes page (tick off, snooze, delete); audited and undoable like any other. */
  updateNote(a: Pick<Annotation, 'accountId' | 'scope' | 'key'>, patch: AnnotationPatch, by: string) {
    const m = this.noteMessage(a);
    if (m) return new Agent(this, 'user', by).annotate(m.id, a.scope, patch);
    // The message is not on this computer (e.g. a note from another one): change the note directly.
    const r = this.ai.setAnnotation(a.accountId, a.scope, a.key, patch, by);
    this.emit('change', this.store.recordChange('annotation.updated', a.accountId, a.key, { scope: a.scope }));
    return r.current;
  }

  /** Set or remove the user's own picture for an address or a whole domain. */
  setAvatar(scope: 'address' | 'domain', address: string, image: string | null): void {
    this.avatars.setManual(scope, address, image);
    this.emit('change', this.store.recordChange('settings.updated', null, 'avatars', { avatars: true }));
  }

  /** Whether this message may load remote images (allowed for it, or for its sender). */
  /** Save the keyboard shortcuts (changed ones only; {} = all defaults). Shared with other computers. */
  setShortcuts(bindings: Record<string, string[]>): ShortcutSettings {
    const s = this.shortcuts.set(bindings);
    this.emit('change', this.store.recordChange('settings.updated', null, 'shortcuts', { shortcuts: true }));
    return s;
  }

  remoteImagesFor(id: number): RemoteImagePermission {
    const m = this.store.getSummary(id);
    return m ? this.remoteImages.permission(m) : { message: false, sender: false };
  }

  /** Allow or withdraw remote images for one message or for every message from its sender. */
  setRemoteImages(id: number, scope: 'message' | 'sender', allowed: boolean): RemoteImagePermission {
    const m = this.store.getSummary(id);
    if (!m) throw new Error(`Zpráva ${id} neexistuje`);
    if (scope === 'sender' && !m.from?.address) throw new Error('Zpráva nemá adresu odesílatele');
    this.remoteImages.set(scope === 'sender' ? RemoteImageStore.senderKey(m.from!.address) : RemoteImageStore.messageKey(m), allowed);
    this.emit('change', this.store.recordChange('settings.updated', m.accountId, id, { remoteImages: scope, allowed }));
    return this.remoteImages.permission(m);
  }

  /** Rules suggested from the user's habits (see HabitStore.suggestions). */
  habitSuggestions() {
    return this.habits.suggestions({
      rules: this.playbook.listRules(),
      folderLabel: (accountId, path) => this.store.getFolder(accountId, path)?.name ?? path,
    });
  }

  // ------------------------------------------------------------------ rules

  /** Tell listeners (UI, MCP wait_for_changes) that guidelines/rules/proposals changed. */
  playbookChanged(what: string, id?: number): void {
    this.emit('change', this.store.recordChange('playbook.updated', null, id ?? 0, { what }));
  }

  private matchable(id: number): (MatchableMessage & { accountId: string; folderSpecialUse: string | null }) | undefined {
    const d = this.store.getDetail(id);
    if (!d) return undefined;
    return { from: d.from, to: d.to, cc: d.cc, subject: d.subject, text: d.text, hasAttachments: d.hasAttachments, accountId: d.accountId, folderSpecialUse: d.folderSpecialUse };
  }

  /**
   * The "save attachments to a folder" actions of these rules, for one message. A folder that does not
   * exist on this computer is skipped (rules are shared by every computer; P:\… may be only at the
   * office). Inline pictures, programs and scripts are never saved; a file already there with the same
   * content is not saved twice, a different one with the same name gets " (2)".
   */
  async saveAttachmentsByRules(id: number, rules: Rule[]): Promise<string[]> {
    const saved: string[] = [];
    const actions = rules.flatMap((r) => r.actions.filter((a) => a.type === 'save_attachments').map((a) => ({ a, r })));
    if (!actions.length) return saved;
    const d = this.store.getDetail(id);
    if (!d) return saved;
    for (const { a, r } of actions) {
      if (a.type !== 'save_attachments') continue;
      const dir = a.folder.trim();
      const isDir = await stat(dir).then((s) => s.isDirectory()).catch(() => false);
      if (!isDir) {
        this.log(`rule "${r.name}": folder ${dir} is not on this computer, attachments not saved`);
        continue;
      }
      const exts = extList(a.ext);
      for (const att of d.attachments) {
        const ext = extname(att.filename).slice(1).toLowerCase();
        if (att.inline && att.contentId && att.contentType.toLowerCase().startsWith('image/')) continue;
        if (UNSAFE_EXT.has(ext) || (exts.length && !exts.includes(ext))) continue;
        try {
          const file = await this.getAttachment(att.id);
          const path = await writeUnique(dir, att.filename || `priloha.${ext || 'bin'}`, file.content);
          if (path) saved.push(path);
        } catch (e) {
          this.log(`rule "${r.name}": saving ${att.filename} to ${dir} failed`, (e as Error).message);
        }
      }
    }
    if (saved.length) this.emit('change', this.store.recordChange('attachments.saved', d.accountId, id, { paths: saved, subject: d.subject }));
    return saved;
  }

  /**
   * New mail in a folder other than the inbox (e.g. moved to "Faktury" by a rule on another computer
   * before this one saw it in the inbox): only the "save attachments" actions run here.
   */
  async saveAttachmentsForNew(ids: number[]): Promise<void> {
    for (const id of ids) {
      const m = this.matchable(id);
      if (!m) continue;
      const rules = this.playbook
        .listRules({ enabledOnly: true, accountId: m.accountId })
        .filter((r) => r.actions.some((a) => a.type === 'save_attachments') && ruleMatches(r, m));
      if (rules.length) await this.saveAttachmentsByRules(id, rules).catch((e) => this.log('saving attachments failed', (e as Error).message));
    }
  }

  /** Execute the actions of the rules that matched one message: flags/tags first, then at most one move. */
  /** Returns how many attachments were saved to disk. */
  private async runActions(id: number, matched: Rule[]): Promise<number> {
    const flags: FlagChange & { addKeywords: string[] } = { addKeywords: [] };
    let move: { folder: string; rule: Rule } | null = null;
    for (const r of matched) {
      for (const a of r.actions) {
        if (a.type === 'mark_read') flags.seen = true;
        else if (a.type === 'flag') flags.flagged = true;
        else if (a.type === 'tag' && !flags.addKeywords.includes(a.tag)) flags.addKeywords.push(a.tag);
        else if (a.type === 'move' && !move) move = { folder: a.folder, rule: r };
      }
    }
    // Attachments are saved first: the message is still where it was found.
    const saved = await this.saveAttachmentsByRules(id, matched);
    const names = matched.map((r) => `„${r.name}“`).join(', ');
    const agent = new Agent(this, 'user', `pravidlo ${names}`);
    if (flags.seen || flags.flagged || flags.addKeywords.length) {
      await agent.setFlags([id], { seen: flags.seen, flagged: flags.flagged, addKeywords: flags.addKeywords.length ? flags.addKeywords : undefined });
    }
    if (move) await new Agent(this, 'user', `pravidlo „${move.rule.name}“`).move([id], move.folder);
    return saved.length;
  }

  /**
   * Run the enabled rules on newly arrived messages (called automatically for new INBOX mail).
   * Rules run in order; a rule with `stop` ends the evaluation for that message.
   */
  async applyRules(ids: number[], opts: { onlyRuleId?: number } = {}): Promise<{ matched: number; byRule: Record<number, number>; saved: number }> {
    const byRule: Record<number, number> = {};
    let saved = 0;
    let matchedMessages = 0;
    for (const id of ids) {
      const m = this.matchable(id);
      if (!m) continue;
      const rules = this.playbook.listRules({ enabledOnly: !opts.onlyRuleId, accountId: m.accountId }).filter((r) => !opts.onlyRuleId || r.id === opts.onlyRuleId);
      const hit: Rule[] = [];
      for (const r of rules) {
        if (!ruleMatches(r, m)) continue;
        hit.push(r);
        if (r.stop) break;
      }
      if (!hit.length) continue;
      matchedMessages++;
      for (const r of hit) byRule[r.id] = (byRule[r.id] ?? 0) + 1;
      try {
        saved += await this.runActions(id, hit);
      } catch (e) {
        this.log(`rule action failed for message ${id}`, (e as Error).message);
      }
    }
    for (const [rid, n] of Object.entries(byRule)) this.playbook.recordHit(Number(rid), n);
    if (matchedMessages) this.playbookChanged('rule.hits');
    return { matched: matchedMessages, byRule, saved };
  }

  /** Dry run: which messages in a folder (default the inbox) would a rule match? Nothing is changed. */
  testRule(rule: Pick<RuleInput, 'match' | 'conditions' | 'accountId'>, opts: { folder?: string; limit?: number } = {}) {
    const { messages } = this.store.search({ accountId: rule.accountId ?? undefined, folder: opts.folder ?? 'inbox', limit: Math.min(opts.limit ?? 500, 500) });
    const hits = messages.filter((s) => {
      const m = this.matchable(s.id);
      return !!m && ruleMatches({ match: rule.match ?? 'all', conditions: rule.conditions }, m);
    });
    return {
      scanned: messages.length,
      matched: hits.length,
      sample: hits.slice(0, 15).map((m) => ({ id: m.id, date: m.date, from: m.from?.address ?? '', subject: m.subject, folder: m.folder })),
    };
  }

  /**
   * Apply one saved rule to the messages already in the inbox (user-triggered). A rule that saves
   * attachments and moves mail elsewhere also saves them from the mail it moved there earlier (e.g.
   * older invoices already in "Faktury"); that folder is only read, nothing in it is changed.
   */
  async runRuleOnInbox(ruleId: number): Promise<{ matched: number; byRule: Record<number, number>; saved: number; savedFrom: number; missingFolders: string[] }> {
    const rule = this.playbook.getRule(ruleId);
    if (!rule) throw new Error(`Rule ${ruleId} not found`);
    const { messages } = this.store.search({ accountId: rule.accountId ?? undefined, folder: 'inbox', limit: 500 });
    const res = await this.applyRules(
      messages.map((m) => m.id),
      { onlyRuleId: ruleId },
    );
    let saved = res.saved;
    let savedFrom = 0;
    const target = rule.actions.find((a) => a.type === 'move');
    if (target?.type === 'move' && rule.actions.some((a) => a.type === 'save_attachments')) {
      const moved = new Set(messages.map((m) => m.id));
      const { messages: there } = this.store.search({ accountId: rule.accountId ?? undefined, folder: target.folder, hasAttachment: true, limit: 500 });
      for (const s of there) {
        if (moved.has(s.id)) continue;
        const m = this.matchable(s.id);
        if (!m || !ruleMatches(rule, m)) continue;
        const n = (await this.saveAttachmentsByRules(s.id, [rule]).catch(() => [])).length;
        saved += n;
        if (n) savedFrom++;
      }
    }
    // Folders this computer does not have (rules are shared; P:\… may be only at the office).
    const missingFolders: string[] = [];
    for (const a of rule.actions) {
      if (a.type !== 'save_attachments') continue;
      if (!(await stat(a.folder.trim()).then((s) => s.isDirectory()).catch(() => false))) missingFolders.push(a.folder.trim());
    }
    return { ...res, saved, savedFrom, missingFolders };
  }

  /**
   * Messages from one address or a whole domain ("@firma.cz"), for one-time bulk actions.
   * where "inbox" = the inbox only; "all" = every folder except Sent, Drafts and Trash.
   */
  findFromSender(q: { value: string; scope: 'address' | 'domain'; accountId?: string | null; where: 'inbox' | 'all' }) {
    const value = q.value.trim().toLowerCase();
    const matches = (addr: string) => (q.scope === 'address' ? addr === value : addr.endsWith(value));
    const found: MessageSummary[] = [];
    for (let offset = 0; offset < 20_000; offset += 500) {
      const page = this.store.search({ accountId: q.accountId ?? undefined, folder: q.where === 'inbox' ? 'inbox' : undefined, from: value, limit: 500, offset });
      for (const m of page.messages) {
        if (!m.from || !matches(m.from.address.toLowerCase())) continue;
        if (q.where === 'all' && ['sent', 'drafts', 'trash'].includes(m.folderSpecialUse ?? '')) continue;
        found.push(m);
      }
      if (page.messages.length < 500) break;
    }
    return {
      count: found.length,
      ids: found.map((m) => m.id),
      sample: found.slice(0, 8).map((m) => ({ id: m.id, date: m.date, subject: m.subject, folder: m.folder })),
    };
  }
}
