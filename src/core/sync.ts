import { randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { sharedPrefs, type EmailCore, type SharedAccountPrefs } from './core.js';
import type { Guideline, GuidelineInput, Rule, RuleInput } from './playbook.js';
import type { Row } from './db/database.js';
import type { AnnotationData } from './ai-store.js';
import type { RemoteImageEntry } from './remote-images.js';
import type { SharedAvatar } from './avatars.js';
import type { ShortcutSettings } from './shortcuts.js';
import type { UnsubscribeRecord } from './store.js';
import type { AccountSettings, AiPolicy, ServerConfig } from './types.js';
import { newSalt, open, passwordCode, seal, type Sealed } from './vault.js';

/**
 * Sharing guidelines, rules and the AI settings of accounts between computers through an ordinary
 * folder (a NAS share, Google Drive, OneDrive, Dropbox…). No server, no account.
 *
 * Each computer writes only its own file `<folder>/emailApp-sync/<deviceId>.json` with everything it
 * has, and reads the files of the others. Two computers therefore never write the same file, which
 * keeps file-syncing services from producing conflict copies. Per item the newest change wins
 * (guidelines and rules by their uid, account settings by e-mail address); deletions travel as
 * tombstones. Passwords and server settings are written only when the user sets a sync password, and
 * then only sealed with it (the "vault"); other computers with the same password offer those accounts
 * and the user picks which ones to add.
 */

export const SYNC_DIR = 'emailApp-sync';
const FORMAT = 'emailapp-sync';
/** Deletions are kept (and shared) this long. */
const TOMBSTONE_DAYS = 180;

export interface SyncSettings {
  /** The shared folder; null = synchronization off. */
  folder: string | null;
  deviceId: string;
  deviceName: string;
  /** Salt of this computer's vault key (scrypt). */
  vaultSalt?: string;
}

/** A whole account as it travels in the vault: servers and passwords included. */
export interface VaultAccount {
  email: string;
  name: string;
  displayName: string;
  imap: ServerConfig;
  smtp: ServerConfig;
  imapPassword: string;
  smtpPassword: string;
  signature: string;
  settings: AccountSettings;
  aiPolicy: AiPolicy;
}

/** An account another computer shares that this one does not have yet. */
export interface OfferedAccount {
  email: string;
  name: string;
  imapHost: string;
  deviceName: string;
}

const PASSWORD = 'sync-password';

/** After a failed run, the folder is checked again only this often (doubling up to the maximum). */
const RETRY_MIN_MS = 60_000;
const RETRY_MAX_MS = 5 * 60_000;

/**
 * File access to the shared folder. Always asynchronous: on an unreachable network drive a single
 * call can take 20 s, and a synchronous one would freeze the whole app for that long.
 */
export type SyncFs = Pick<typeof nodeFs, 'mkdir' | 'readdir' | 'readFile' | 'rename' | 'stat' | 'writeFile'>;

interface SharedGuideline {
  uid: string;
  updatedAt: string;
  updatedBy: string;
  title: string;
  body: string;
  scope: Guideline['scope'];
  /** For scope "account": the account's e-mail address (account ids differ per computer). */
  scopeValue: string | null;
  enabled: boolean;
}

interface SharedRule {
  uid: string;
  updatedAt: string;
  updatedBy: string;
  name: string;
  /** E-mail address of the account; null = all accounts. */
  account: string | null;
  enabled: boolean;
  match: Rule['match'];
  conditions: Rule['conditions'];
  actions: Rule['actions'];
  stop: boolean;
}

interface SharedNote {
  /** e-mail|scope|key */
  uid: string;
  updatedAt: string;
  updatedBy: string;
  account: string;
  scope: 'message' | 'thread';
  key: string;
  /** Message-ID of the newest message of the thread: finds the thread when its id differs here. */
  anchor: string | null;
  data: AnnotationData;
}

/**
 * A newsletter unsubscribed from (or, deleted, forgotten again). Only what became of it travels; no
 * computer repeats the request. Forgotten ones are kept here and not among the tombstones, because
 * versions before 0.6.18 take a tombstone of an unknown kind for a rule's.
 */
type SharedUnsubscribe = UnsubscribeRecord & { account: string };

interface DeviceFile {
  format: typeof FORMAT;
  version: 1;
  deviceId: string;
  deviceName: string;
  writtenAt: string;
  guidelines: SharedGuideline[];
  rules: SharedRule[];
  tombstones: { kind: 'guideline' | 'rule' | 'note'; uid: string; deletedAt: string }[];
  accounts: { email: string; updatedAt: string; prefs: SharedAccountPrefs }[];
  /** Notes on threads and messages (summary, priority, todo, reminder). */
  notes?: SharedNote[];
  /** Newsletters unsubscribed from. */
  unsubscribes?: SharedUnsubscribe[];
  /** Senders and messages allowed to load remote images. */
  remoteImages?: RemoteImageEntry[];
  /** Pictures the user set for senders (automatically found logos are not shared). */
  avatars?: SharedAvatar[];
  /** Keyboard shortcuts changed from their defaults. */
  shortcuts?: ShortcutSettings;
  /** Whole accounts sealed with the sync password (absent without one). */
  vault?: Sealed;
}

export interface SyncDevice {
  deviceId: string;
  deviceName: string;
  writtenAt: string;
}

export interface SyncStatus {
  settings: SyncSettings;
  lastSyncAt: string | null;
  lastError: string | null;
  /** What the last runs changed here. */
  lastChanges: string[];
  /** Other computers that write to the folder. */
  devices: SyncDevice[];
  vault: {
    /** A sync password is set on this computer. */
    password: boolean;
    /** Short code of that password: the same code on two computers = the same password. */
    passwordCode: string | null;
    /** Accounts of the other computers that are not here yet. */
    offered: OfferedAccount[];
    /** Computers whose accounts cannot be opened (no password here, or a different one). */
    locked: string[];
  };
}

export interface SyncResult {
  changed: string[];
  wrote: boolean;
  devices: SyncDevice[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function guidelineKey(g: Pick<SharedGuideline, 'title' | 'body' | 'scope' | 'scopeValue'>) {
  return JSON.stringify([g.title.trim(), g.body, g.scope, g.scopeValue?.toLowerCase() ?? null]);
}
function ruleKey(r: Pick<SharedRule, 'name' | 'account' | 'match' | 'conditions' | 'actions'>) {
  return JSON.stringify([r.name.trim(), r.account?.toLowerCase() ?? null, r.match, r.conditions, r.actions]);
}

export class SyncService {
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private running: Promise<SyncResult> | null = null;
  private again = false;
  private polling = false;
  /** Failed runs in a row, and when polling may try the folder again. */
  private failures = 0;
  private retryAt = 0;
  private fs: SyncFs;
  private seen = '';
  private lastWritten = '';
  private status: Omit<SyncStatus, 'settings' | 'vault'> = { lastSyncAt: null, lastError: null, lastChanges: [], devices: [] };
  /** The sync password (undefined = not read from the secret store yet). */
  private pw: string | null | undefined;
  private pwCode: string | null = null;
  private offers = new Map<string, { account: VaultAccount; deviceName: string }>();
  private locked: string[] = [];
  /** The last vault written, reused while its content stays the same (a new IV would rewrite the file). */
  private ownVault: { plain: string; pw: string; box: Sealed } | null = null;
  private onChange = (c: { kind: string; data?: Record<string, unknown> }) => {
    // Local edits of guidelines, rules or account settings, and unsubscribing: share them soon. Our own imports also
    // land here; the next run then finds nothing new and writes nothing.
    if (c.kind === 'playbook.updated' || c.kind === 'annotation.updated' || c.kind === 'account.updated' || c.kind === 'account.added' || c.kind === 'account.removed' || (c.kind === 'message.updated' && c.data?.['unsubscribed']) || (c.kind === 'settings.updated' && !c.data?.['sync'] && !c.data?.['auto'])) this.schedule(1500);
  };

  constructor(
    private core: EmailCore,
    private opts: { pollMs?: number; log?: (msg: string) => void; fs?: SyncFs } = {},
  ) {
    this.fs = opts.fs ?? nodeFs;
  }

  private exists(path: string): Promise<boolean> {
    return this.fs.stat(path).then(
      () => true,
      () => false,
    );
  }

  // ------------------------------------------------------------ settings

  settings(): SyncSettings {
    const r = this.core.store.db.get<Row>(`SELECT value FROM app_settings WHERE key = 'sync'`);
    let s: Partial<SyncSettings> = {};
    try {
      s = r ? (JSON.parse(r['value'] as string) as Partial<SyncSettings>) : {};
    } catch {
      /* default */
    }
    if (!s.deviceId) {
      s = { folder: null, deviceName: hostname(), ...s, deviceId: randomBytes(6).toString('hex') };
      this.save(s as SyncSettings);
    }
    return { folder: s.folder ?? null, deviceId: s.deviceId!, deviceName: s.deviceName || hostname(), ...(s.vaultSalt ? { vaultSalt: s.vaultSalt } : {}) };
  }

  private save(s: SyncSettings) {
    this.core.store.db.run(`INSERT INTO app_settings (key, value) VALUES ('sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(s)]);
  }

  /** Turn synchronization on (a folder) or off (null), or rename this computer. Runs a sync right away. */
  async configure(patch: { folder?: string | null; deviceName?: string }): Promise<SyncStatus> {
    const cur = this.settings();
    const folder = patch.folder === undefined ? cur.folder : patch.folder ? patch.folder.trim() : null;
    if (folder && !(await this.exists(folder))) throw new Error(`Složka ${folder} neexistuje nebo není dostupná`);
    this.save({ ...cur, folder, deviceName: patch.deviceName?.trim() || cur.deviceName });
    this.seen = '';
    this.lastWritten = '';
    this.failures = this.retryAt = 0;
    this.status = { lastSyncAt: null, lastError: null, lastChanges: [], devices: [] };
    if (folder) {
      this.start();
      await this.syncNow();
    } else this.stop();
    return this.getStatus();
  }

  getStatus(): SyncStatus {
    const offered = [...this.offers.values()]
      .filter(({ account }) => !this.accountIdOf(account.email))
      .map(({ account, deviceName }) => ({ email: account.email, name: account.name, imapHost: account.imap.host, deviceName }));
    return { settings: this.settings(), ...this.status, vault: { password: !!this.pw, passwordCode: this.pw ? this.pwCode : null, offered, locked: this.locked } };
  }

  /** Read the sync password from the secret store (once). */
  async loadPassword(): Promise<string | null> {
    if (this.pw === undefined) {
      this.pw = (await this.core.getSecret(PASSWORD).catch(() => undefined)) ?? null;
      this.pwCode = this.pw ? await passwordCode(this.pw) : null;
    }
    return this.pw;
  }

  /**
   * Set (or with null remove) the sync password. With one, this computer shares its accounts with
   * servers and passwords, sealed; the same password on the other computers opens them.
   */
  async setPassword(password: string | null): Promise<SyncStatus> {
    const pw = password?.trim() ? password : null;
    if (pw && pw.length < 8) throw new Error('Heslo musí mít aspoň 8 znaků');
    await this.core.setSecret(PASSWORD, pw);
    this.pw = pw;
    this.pwCode = pw ? await passwordCode(pw) : null;
    this.ownVault = null;
    this.lastWritten = '';
    this.offers.clear();
    this.locked = [];
    if (this.settings().folder) await this.syncNow();
    return this.getStatus();
  }

  /** Add the chosen accounts offered by the other computers (servers, passwords and settings as they are there). */
  async addSharedAccounts(emails: string[]): Promise<{ added: { id: string; email: string }[]; failed: { email: string; error: string }[] }> {
    const added: { id: string; email: string }[] = [];
    const failed: { email: string; error: string }[] = [];
    for (const email of emails) {
      const o = this.offers.get(email.toLowerCase());
      if (!o) {
        failed.push({ email, error: 'Účet už není nabízen, synchronizujte znovu' });
        continue;
      }
      if (this.accountIdOf(email)) {
        failed.push({ email, error: 'Účet už tu je' });
        continue;
      }
      const a = o.account;
      try {
        const r = await this.core.addAccount(
          { email: a.email, name: a.name, displayName: a.displayName, imap: a.imap, smtp: a.smtp, imapPassword: a.imapPassword, smtpPassword: a.smtpPassword, signature: a.signature, settings: a.settings, aiPolicy: a.aiPolicy },
          { skipVerify: true },
        );
        added.push({ id: r.id, email: r.email });
        this.offers.delete(email.toLowerCase());
      } catch (e) {
        failed.push({ email, error: (e as Error).message });
      }
    }
    return { added, failed };
  }

  // ------------------------------------------------------------ lifecycle

  /** Watch for changes here (events) and there (polling the folder). Safe to call again. */
  start(): void {
    this.core.off('change', this.onChange);
    if (!this.settings().folder) return;
    this.core.on('change', this.onChange);
    if (!this.timer) {
      this.timer = setInterval(() => void this.poll(), this.opts.pollMs ?? 30_000);
      this.timer.unref?.();
    }
    this.schedule(2000);
  }

  stop(): void {
    this.core.off('change', this.onChange);
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.timer = this.debounce = null;
  }

  private schedule(ms: number) {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.syncNow().catch(() => undefined), ms);
    this.debounce.unref?.();
  }

  /** Cheap check: did any file of another computer change since the last run? */
  private async poll(): Promise<void> {
    // One check at a time: calls to an unreachable drive must not pile up.
    if (this.polling || this.running || Date.now() < this.retryAt) return;
    this.polling = true;
    try {
      const dir = this.dir();
      if (!dir) return;
      // After a failure run in full: local changes may still wait to be written.
      const changed =
        this.failures > 0 ||
        (await this.fingerprint(dir).catch((e: Error) => {
          this.failed(e);
          return this.seen;
        })) !== this.seen;
      if (changed) await this.syncNow().catch(() => undefined); // recorded by run()
    } finally {
      this.polling = false;
    }
  }

  /** The folder could not be reached: say so and leave it alone for a while. */
  private failed(e: Error): void {
    this.status.lastError = e.message;
    this.retryAt = Date.now() + Math.min(RETRY_MIN_MS * 2 ** this.failures++, RETRY_MAX_MS);
  }

  private dir(): string | null {
    const f = this.settings().folder;
    return f ? join(f, SYNC_DIR) : null;
  }

  private async fingerprint(dir: string): Promise<string> {
    const own = `${this.settings().deviceId}.json`;
    const files = await this.fs.readdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [] as string[];
      throw e;
    });
    const out: string[] = [];
    for (const f of files.filter((x) => x.endsWith('.json') && x !== own).sort()) {
      const st = await this.fs.stat(join(dir, f));
      out.push(`${f}:${st.mtimeMs}:${st.size}`);
    }
    return out.join('|');
  }

  /** Merge the other computers' files into this one, then write this computer's file. */
  syncNow(): Promise<SyncResult> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      // Yield first: without it a run that ends at once (no folder) would clear `running`
      // before the assignment below, leaving a stale promise behind.
      await Promise.resolve();
      try {
        // A failed run does not cancel one asked for meanwhile (e.g. the folder was just changed).
        let r = await this.run().catch((e: Error) => {
          if (!this.again) throw e;
          return { changed: [], wrote: false, devices: [] } as SyncResult;
        });
        while (this.again) {
          this.again = false;
          const n = await this.run();
          r = { changed: [...r.changed, ...n.changed], wrote: r.wrote || n.wrote, devices: n.devices };
        }
        return r;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  // ------------------------------------------------------------ the run

  private async run(): Promise<SyncResult> {
    const dir = this.dir();
    if (!dir) return { changed: [], wrote: false, devices: [] };
    try {
      await this.fs.mkdir(dir, { recursive: true });
      this.seen = await this.fingerprint(dir);
      const others = await this.readOthers(dir);
      const changed = this.merge(others);
      await this.openVaults(others);
      const wrote = await this.writeOwn(dir);
      this.failures = this.retryAt = 0;
      const devices = others.map((d) => ({ deviceId: d.deviceId, deviceName: d.deviceName, writtenAt: d.writtenAt }));
      this.status = { lastSyncAt: new Date().toISOString(), lastError: null, lastChanges: changed.length ? changed : this.status.lastChanges, devices };
      if (changed.length) {
        this.opts.log?.(`sync: ${changed.join('; ')}`);
        this.core.playbookChanged('sync');
      }
      return { changed, wrote, devices };
    } catch (e) {
      this.failed(e as Error);
      throw e;
    }
  }

  private async readOthers(dir: string): Promise<DeviceFile[]> {
    const me = this.settings().deviceId;
    const out: DeviceFile[] = [];
    for (const f of await this.fs.readdir(dir)) {
      if (!f.endsWith('.json') || f === `${me}.json`) continue;
      try {
        const d = JSON.parse(await this.fs.readFile(join(dir, f), 'utf8')) as DeviceFile;
        if (d.format === FORMAT && d.deviceId && d.deviceId !== me) out.push(d);
      } catch {
        // Half-written or foreign file: try again next time.
      }
    }
    return out;
  }

  private emailOf(accountId: string | null): string | null {
    if (!accountId) return null;
    return this.core.store.getAccount(accountId)?.email.toLowerCase() ?? null;
  }
  private accountIdOf(email: string): string | undefined {
    return this.core.listAccounts().find((a) => a.email.toLowerCase() === email.toLowerCase())?.id;
  }

  /** This computer's state in the shared format. */
  snapshot(): DeviceFile {
    const s = this.settings();
    const pb = this.core.playbook;
    return {
      format: FORMAT,
      version: 1,
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      writtenAt: new Date().toISOString(),
      guidelines: pb.listGuidelines().flatMap((g): SharedGuideline[] => {
        const scopeValue = g.scope === 'account' ? this.emailOf(g.scopeValue) : g.scopeValue;
        if (g.scope === 'account' && !scopeValue) return [];
        return [{ uid: g.uid, updatedAt: g.updatedAt, updatedBy: g.updatedBy, title: g.title, body: g.body, scope: g.scope, scopeValue, enabled: g.enabled }];
      }),
      rules: pb.listRules().flatMap((r): SharedRule[] => {
        const account = this.emailOf(r.accountId);
        if (r.accountId && !account) return [];
        return [{ uid: r.uid, updatedAt: r.updatedAt, updatedBy: r.updatedBy, name: r.name, account, enabled: r.enabled, match: r.match, conditions: r.conditions, actions: r.actions, stop: r.stop }];
      }),
      tombstones: pb.listTombstones().flatMap((t) => {
        if (t.kind !== 'note') return [t];
        // Notes are kept per local account id; on disk they go by e-mail address.
        const [acc, ...rest] = t.uid.split('|');
        const email = this.emailOf(acc ?? null);
        return email ? [{ ...t, uid: [email, ...rest].join('|') }] : [];
      }),
      notes: this.core.ai.allAnnotations().flatMap((a): SharedNote[] => {
        const email = this.emailOf(a.accountId);
        if (!email) return [];
        const m = this.core.noteMessage(a);
        const { summary, priority, category, todo, notes, labels, remindAt, todoDoneAt } = a;
        return [
          {
            uid: `${email}|${a.scope}|${a.key}`,
            updatedAt: a.updatedAt,
            updatedBy: a.updatedBy,
            account: email,
            scope: a.scope,
            key: a.key,
            anchor: m?.messageId ?? null,
            data: { summary, priority, category, todo, notes, labels, remindAt, todoDoneAt },
          },
        ];
      }),
      accounts: this.core.listAccounts().map((a) => ({ email: a.email.toLowerCase(), updatedAt: this.core.store.prefsUpdatedAt(a.id), prefs: sharedPrefs(a) })),
      unsubscribes: this.core.store.listUnsubscribed().flatMap(({ accountId, ...u }): SharedUnsubscribe[] => {
        const account = this.emailOf(accountId);
        if (!account) return [];
        // A web address may hold a personal token and nobody needs it: each computer has it in the
        // message. The mail address does travel, so that the message can be sent from any of them.
        return [{ account, ...u, ...(u.deleted || u.method === 'mail' ? {} : { target: '' }) } as SharedUnsubscribe];
      }),
      remoteImages: this.core.remoteImages.list(),
      avatars: this.core.avatars.listManual(),
      ...(this.core.shortcuts.get().updatedAt ? { shortcuts: this.core.shortcuts.get() } : {}),
    };
  }

  /** Open the other computers' vaults: accounts missing here become offers. */
  private async openVaults(others: DeviceFile[]): Promise<void> {
    const pw = await this.loadPassword();
    const offers = new Map<string, { account: VaultAccount; deviceName: string; writtenAt: string }>();
    const locked: string[] = [];
    for (const d of others) {
      if (!d.vault) continue;
      const v = pw ? await open<{ accounts: VaultAccount[] }>(d.vault, pw) : null;
      if (!v) {
        locked.push(d.deviceName);
        continue;
      }
      for (const a of v.accounts ?? []) {
        const email = a.email.toLowerCase();
        if (this.accountIdOf(email)) continue;
        const cur = offers.get(email);
        if (!cur || d.writtenAt > cur.writtenAt) offers.set(email, { account: a, deviceName: d.deviceName, writtenAt: d.writtenAt });
      }
    }
    this.offers = new Map([...offers].map(([k, { account, deviceName }]) => [k, { account, deviceName }]));
    this.locked = locked;
  }

  /** This computer's accounts sealed with the sync password; undefined without one. */
  private async vault(): Promise<Sealed | undefined> {
    const pw = await this.loadPassword();
    if (!pw) return undefined;
    const accounts: VaultAccount[] = [];
    for (const a of this.core.listAccounts()) {
      const p = await this.core.accountPasswords(a.id);
      accounts.push({ email: a.email.toLowerCase(), name: a.name, displayName: a.displayName, imap: a.imap, smtp: a.smtp, imapPassword: p.imap, smtpPassword: p.smtp, signature: a.signature, settings: a.settings, aiPolicy: a.aiPolicy });
    }
    const plain = JSON.stringify({ accounts });
    if (this.ownVault && this.ownVault.plain === plain && this.ownVault.pw === pw) return this.ownVault.box;
    let s = this.settings();
    if (!s.vaultSalt) {
      s = { ...s, vaultSalt: newSalt() };
      this.save(s);
    }
    const box = await seal({ accounts }, pw, s.vaultSalt!);
    this.ownVault = { plain, pw, box };
    return box;
  }

  /** Write this computer's file when its content changed (atomically: temp file, then rename). */
  private async writeOwn(dir: string): Promise<boolean> {
    const snap = { ...this.snapshot(), vault: await this.vault() };
    const body = JSON.stringify({ ...snap, writtenAt: '' });
    const file = join(dir, `${snap.deviceId}.json`);
    if (body === this.lastWritten && (await this.exists(file))) return false;
    const tmp = `${file}.tmp`;
    await this.fs.writeFile(tmp, JSON.stringify(snap, null, 1));
    await this.fs.rename(tmp, file);
    this.lastWritten = body;
    return true;
  }

  /** Apply what the other computers have and this one does not (newest change wins). Returns what changed. */
  merge(others: DeviceFile[]): string[] {
    const pb = this.core.playbook;
    const changed: string[] = [];
    const by = (d: { deviceName: string }) => `synchronizace (${d.deviceName})`;

    // Newest version of each item across the other computers.
    const newest = <T extends { uid: string; updatedAt: string }>(pick: (d: DeviceFile) => T[]) => {
      const m = new Map<string, { item: T; from: DeviceFile }>();
      for (const d of others) for (const it of pick(d) ?? []) if (!m.has(it.uid) || it.updatedAt > m.get(it.uid)!.item.updatedAt) m.set(it.uid, { item: it, from: d });
      return m;
    };
    const remoteG = newest((d) => d.guidelines);
    const remoteR = newest((d) => d.rules);
    const tombs = new Map<string, { deletedAt: string; from: DeviceFile }>();
    for (const d of others) for (const t of d.tombstones ?? []) {
      const k = `${t.kind}|${t.uid}`;
      if (!tombs.has(k) || t.deletedAt > tombs.get(k)!.deletedAt) tombs.set(k, { deletedAt: t.deletedAt, from: d });
    }
    const localTombs = new Map(pb.listTombstones().map((t) => [`${t.kind}|${t.uid}`, t.deletedAt]));

    // First meeting: the same guideline/rule created on two computers separately gets one uid.
    const remoteGKeys = new Map([...remoteG.values()].map(({ item }) => [guidelineKey(item), item.uid]));
    for (const g of pb.listGuidelines()) {
      if (remoteG.has(g.uid)) continue;
      const uid = remoteGKeys.get(guidelineKey({ ...g, scopeValue: g.scope === 'account' ? this.emailOf(g.scopeValue) : g.scopeValue }));
      if (uid && !pb.getByUid('guideline', uid)) pb.adoptUid('guideline', g.id, uid);
    }
    const remoteRKeys = new Map([...remoteR.values()].map(({ item }) => [ruleKey(item), item.uid]));
    for (const r of pb.listRules()) {
      if (remoteR.has(r.uid)) continue;
      const uid = remoteRKeys.get(ruleKey({ ...r, account: this.emailOf(r.accountId) }));
      if (uid && !pb.getByUid('rule', uid)) pb.adoptUid('rule', r.id, uid);
    }

    // Guidelines
    for (const [uid, { item, from }] of remoteG) {
      const tomb = tombs.get(`guideline|${uid}`);
      if (tomb && tomb.deletedAt >= item.updatedAt) continue; // deleted after this change: handled below
      if ((localTombs.get(`guideline|${uid}`) ?? '') >= item.updatedAt) continue; // deleted here later
      const cur = pb.getByUid('guideline', uid);
      if (cur && cur.updatedAt >= item.updatedAt) continue;
      let scopeValue = item.scopeValue;
      if (item.scope === 'account') {
        const id = item.scopeValue ? this.accountIdOf(item.scopeValue) : undefined;
        if (!id) continue; // that account is not on this computer
        scopeValue = id;
      }
      const input: GuidelineInput = { title: item.title, body: item.body, scope: item.scope, scopeValue, enabled: item.enabled };
      if (cur && same([cur.title, cur.body, cur.scope, cur.scopeValue, cur.enabled], [input.title, input.body, input.scope, input.scopeValue, input.enabled])) continue;
      try {
        pb.syncPutGuideline(uid, input, item.updatedAt, by(from));
        changed.push(`${cur ? 'upraven' : 'přidán'} pokyn „${item.title}“`);
      } catch (e) {
        this.opts.log?.(`sync: guideline ${uid} skipped: ${(e as Error).message}`);
      }
    }

    // Rules
    for (const [uid, { item, from }] of remoteR) {
      const tomb = tombs.get(`rule|${uid}`);
      if (tomb && tomb.deletedAt >= item.updatedAt) continue;
      if ((localTombs.get(`rule|${uid}`) ?? '') >= item.updatedAt) continue;
      const cur = pb.getByUid('rule', uid);
      if (cur && cur.updatedAt >= item.updatedAt) continue;
      let accountId: string | null = null;
      if (item.account) {
        accountId = this.accountIdOf(item.account) ?? null;
        if (!accountId) continue;
      }
      const input: RuleInput = { name: item.name, accountId, enabled: item.enabled, match: item.match, conditions: item.conditions, actions: item.actions, stop: item.stop };
      if (cur && same([cur.name, cur.accountId, cur.enabled, cur.match, cur.conditions, cur.actions, cur.stop], [input.name, input.accountId, input.enabled, input.match, input.conditions, input.actions, input.stop])) continue;
      try {
        pb.syncPutRule(uid, input, item.updatedAt, by(from));
        changed.push(`${cur ? 'upraveno' : 'přidáno'} pravidlo „${item.name}“`);
      } catch (e) {
        this.opts.log?.(`sync: rule ${uid} skipped: ${(e as Error).message}`);
      }
    }

    // Deletions
    for (const [k, { deletedAt, from }] of tombs) {
      const [kind, uid] = k.split(/\|(.*)/s) as ['guideline' | 'rule' | 'note', string];
      if (kind === 'note') continue;
      const cur: Guideline | Rule | undefined = kind === 'guideline' ? pb.getByUid('guideline', uid) : pb.getByUid('rule', uid);
      if (cur && cur.updatedAt > deletedAt) continue; // edited here after it was deleted there: keep it
      if (!cur && (localTombs.get(k) ?? '') >= deletedAt) continue;
      pb.syncDelete(kind, uid, deletedAt, by(from));
      if (cur) changed.push(`smazán${kind === 'guideline' ? ' pokyn' : 'o pravidlo'} „${'title' in cur ? cur.title : cur.name}“`);
    }
    pb.pruneTombstones(new Date(Date.now() - TOMBSTONE_DAYS * 86400_000).toISOString());

    changed.push(...this.mergeNotes(others, tombs, localTombs));

    changed.push(...this.mergeUnsubscribes(others));

    const images = this.core.remoteImages.merge(others.flatMap((d) => d.remoteImages ?? []));
    if (images) {
      changed.push(`vzdálené obrázky: ${images} ${images === 1 ? 'změna' : 'změn'}`);
      this.core.emit('change', this.core.store.recordChange('settings.updated', null, 'sync', { sync: true, remoteImages: true }));
    }

    const pics = this.core.avatars.mergeManual(others.flatMap((d) => d.avatars ?? []));
    if (pics) {
      changed.push(`obrázky odesílatelů: ${pics} ${pics === 1 ? 'změna' : 'změn'}`);
      this.core.emit('change', this.core.store.recordChange('settings.updated', null, 'sync', { sync: true, avatars: true }));
    }

    const keys = others.map((d) => d.shortcuts).filter((s): s is ShortcutSettings => !!s?.updatedAt).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
    if (this.core.shortcuts.merge(keys)) {
      changed.push('klávesové zkratky');
      this.core.emit('change', this.core.store.recordChange('settings.updated', null, 'sync', { sync: true, shortcuts: true }));
    }

    // Shared account settings (AI permissions, signatures, trash), matched by e-mail address.
    const prefs = new Map<string, { updatedAt: string; prefs: SharedAccountPrefs }>();
    for (const d of others) for (const a of d.accounts ?? []) if (a.updatedAt && (!prefs.has(a.email) || a.updatedAt > prefs.get(a.email)!.updatedAt)) prefs.set(a.email, a);
    for (const a of this.core.listAccounts()) {
      const r = prefs.get(a.email.toLowerCase());
      if (!r || r.updatedAt <= this.core.store.prefsUpdatedAt(a.id)) continue;
      if (same(sharedPrefs(a), r.prefs)) {
        this.core.store.touchPrefs(a.id, r.updatedAt);
        continue;
      }
      this.core.applySharedPrefs(a.id, r.prefs, r.updatedAt);
      changed.push(`nastavení účtu ${a.email}`);
    }
    return changed;
  }

  /** Unsubscribes: per account and sender the newest record wins, a forgotten one included. */
  private mergeUnsubscribes(others: DeviceFile[]): string[] {
    const store = this.core.store;
    const newest = new Map<string, SharedUnsubscribe>();
    for (const d of others) for (const u of d.unsubscribes ?? []) {
      const k = `${u.account}|${u.address}`;
      if (!newest.has(k) || u.updatedAt > newest.get(k)!.updatedAt) newest.set(k, u);
    }
    const local = new Map(store.listUnsubscribed().map((u) => [`${u.accountId}|${u.address}`, u]));
    const oldest = new Date(Date.now() - TOMBSTONE_DAYS * 86400_000).toISOString();
    let n = 0;
    for (const { account, ...u } of newest.values()) {
      const accountId = this.accountIdOf(account);
      if (!accountId) continue; // that account is not on this computer
      if (u.deleted && u.updatedAt < oldest) continue; // expired here, not to be brought back
      const cur = local.get(`${accountId}|${u.address}`);
      if (cur && cur.updatedAt >= u.updatedAt) continue;
      store.syncUnsubscribed(accountId, u);
      if (!u.deleted || (cur && !cur.deleted)) n++;
    }
    if (!n) return [];
    this.core.emit('change', store.recordChange('settings.updated', null, 'sync', { sync: true, unsubscribed: true }));
    return [`odhlášené odběry: ${n} ${n === 1 ? 'změna' : 'změn'}`];
  }

  /** Notes: newest change wins, deletions travel; matched to the local account by e-mail. */
  private mergeNotes(others: DeviceFile[], tombs: Map<string, { deletedAt: string; from: DeviceFile }>, localTombs: Map<string, string>): string[] {
    const ai = this.core.ai;
    const changed: string[] = [];
    let n = 0;
    let removed = 0;
    const newest = new Map<string, { note: SharedNote; from: DeviceFile }>();
    for (const d of others) for (const x of d.notes ?? []) if (!newest.has(x.uid) || x.updatedAt > newest.get(x.uid)!.note.updatedAt) newest.set(x.uid, { note: x, from: d });
    // Local tombstones are keyed by account id; compare by e-mail.
    const localNoteTomb = (accountId: string, scope: string, key: string) => localTombs.get(`note|${accountId}|${scope}|${key}`) ?? '';

    for (const { note, from } of newest.values()) {
      const tomb = tombs.get(`note|${note.uid}`);
      if (tomb && tomb.deletedAt >= note.updatedAt) continue;
      const accountId = this.accountIdOf(note.account);
      if (!accountId) continue;
      let key = note.key;
      if (note.scope === 'thread' && note.anchor && !this.core.store.search({ accountId, threadId: key, limit: 1 }).messages.length) {
        const id = this.core.store.findByMessageId(accountId, note.anchor);
        const s = id ? this.core.store.getSummary(id) : undefined;
        if (s) key = s.threadId;
      }
      if (localNoteTomb(accountId, note.scope, key) >= note.updatedAt) continue;
      const cur = ai.getAnnotation(accountId, note.scope, key);
      if (cur && cur.updatedAt >= note.updatedAt) continue;
      if (cur) {
        const { summary, priority, category, todo, notes, labels, remindAt, todoDoneAt } = cur;
        if (same({ summary, priority, category, todo, notes, labels, remindAt, todoDoneAt }, note.data)) continue;
      }
      ai.syncPutAnnotation(accountId, note.scope, key, note.data, note.updatedAt, `synchronizace (${from.deviceName})`);
      n++;
    }
    for (const [k, { deletedAt }] of tombs) {
      if (!k.startsWith('note|')) continue;
      const [email, scope, ...rest] = k.slice(5).split('|');
      const accountId = email ? this.accountIdOf(email) : undefined;
      if (!accountId || (scope !== 'thread' && scope !== 'message')) continue;
      const key = rest.join('|');
      const cur = ai.getAnnotation(accountId, scope, key);
      if (cur && cur.updatedAt > deletedAt) continue;
      if (!cur && localNoteTomb(accountId, scope, key) >= deletedAt) continue;
      ai.syncDeleteAnnotation(accountId, scope, key, deletedAt);
      if (cur) removed++;
    }
    if (n) changed.push(`poznámky: ${n} ${n === 1 ? 'nová nebo upravená' : 'nových nebo upravených'}`);
    if (removed) changed.push(`smazané poznámky: ${removed}`);
    if (n || removed) this.core.emit('change', this.core.store.recordChange('annotation.updated', null, 'sync', { sync: true }));
    return changed;
  }
}
