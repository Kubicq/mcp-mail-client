import { BrowserWindow, dialog, nativeTheme, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Agent, decide, decideApproval, decideProposal } from '../core/agent.js';
import type { Guideline, GuidelineInput, ProposalStatus, Rule, RuleInput } from '../core/playbook.js';
import type { EmailCore, FlagChange } from '../core/core.js';
import type { HabitSettings } from '../core/habits.js';
import type { AnnotationPatch, ApprovalStatus } from '../core/ai-store.js';
import type { Account, AccountSettings, AiPolicy, NewAccountInput, SearchQuery, SendInput } from '../core/types.js';
import { mcpToken } from '../mcp/transport.js';
import type { ChatContext, ChatService } from './chat.js';
import { appInfo, checkForUpdate } from './about.js';
import type { SyncService } from '../core/sync.js';

export interface McpInfo {
  url: string | null;
  token: string;
  error: string | null;
  claudeCodeHttp: string;
  claudeCodeStdio: string;
  claudeDesktopJson: string;
}

/**
 * Everything the renderer may call. Each key becomes an IPC channel `api:<key>`; the renderer gets a
 * typed proxy (see renderer/api.ts). Human actions go through Agent('user') so they are audited too.
 */
/** How to run the CLI as a plain Node process: `node` in development, the app's own exe once installed. */
export interface NodeCommand {
  command: string;
  env?: Record<string, string>;
}

export function createApi(
  core: EmailCore,
  ctx: { mcp: () => { url: string | null; error: string | null }; cliPath: string; node: NodeCommand; chat: ChatService; sync: SyncService; openMessageWindow: (id: number) => void; setBadge: (image: string | null, count: number) => void },
) {
  const user = new Agent(core, 'user', 'desktop');
  /** Remove the old copy of an edited draft (only ever a message in Drafts). */
  const dropDraft = async (id?: number) => {
    if (id && core.isDraft(id)) await user.deletePermanently([id]).catch(() => undefined);
  };
  const withCaps = (a: Account) => ({
    ...a,
    aiCan: Object.fromEntries(
      (['organize', 'move', 'trash', 'delete', 'draft', 'send'] as const).map((c) => {
        const d = decide(a, c);
        return [c, d.allowed ? (d.approval ? 'approval' : 'yes') : 'no'];
      }),
    ) as Record<string, 'yes' | 'no' | 'approval'>,
  });

  return {
    // accounts
    listAccounts: () => core.listAccounts().map(withCaps),
    accountStatus: () => core.listAccounts().map((a) => core.accountStatus(a.id)),
    addAccount: async (input: NewAccountInput) => {
      const a = await core.addAccount(input);
      core.sync(a.id).catch(() => undefined);
      core.startSync();
      return { ...withCaps(a), discoveredVia: a.discoveredVia };
    },
    updateAccount: async (
      id: string,
      patch: Partial<Pick<Account, 'name' | 'email' | 'displayName' | 'imap' | 'smtp' | 'signature' | 'syncEnabled'>> & {
        settings?: Partial<AccountSettings>;
        aiPolicy?: Partial<AiPolicy>;
        imapPassword?: string;
        smtpPassword?: string;
      },
    ) => withCaps(await core.updateAccount(id, patch)),
    removeAccount: (id: string) => core.removeAccount(id),
    discover: (email: string) => core.discover(email),
    testAccount: (id: string) => core.testAccount(id),
    sync: (accountId?: string) => core.sync(accountId),

    // reading
    folders: (accountId: string) => core.listFolders(accountId),
    search: (q: SearchQuery) => core.search(q),
    tags: () => core.listTags(),
    overview: () => core.ai.overview(),
    message: async (id: number) => ({ ...(await core.getMessage(id)), annotations: user.annotationsFor(id), remoteImages: core.remoteImagesFor(id) }),
    /** The HTML with pictures embedded in the message (cid:) filled in; loaded after the message is shown. */
    messageInlineHtml: async (id: number) => core.htmlWithInlineImages(await core.getMessage(id)),
    /** The raw message source (headers, MIME parts) for "Zdroj". */
    messageSource: (id: number) => core.messageSource(id),
    // remote images: allowed for one message or for a sender (remembered, shared with other computers)
    setRemoteImages: (id: number, scope: 'message' | 'sender', allowed: boolean) => core.setRemoteImages(id, scope, allowed),
    // keyboard shortcuts changed from their defaults (shared with other computers)
    shortcuts: () => core.shortcuts.get(),
    setShortcuts: (bindings: Record<string, string[]>) => core.setShortcuts(bindings),
    // pictures of senders instead of initials
    avatars: (addresses: string[]) => core.avatars.forAddresses(addresses.slice(0, 500)),
    avatarInfo: (address: string) => core.avatars.info(address),
    setAvatar: (scope: 'address' | 'domain', address: string, image: string | null) => core.setAvatar(scope, address, image),
    refreshLogo: (address: string) => core.avatars.refresh(address),
    avatarSettings: (patch?: { autoLogos?: boolean }) => (patch ? core.avatars.updateSettings(patch) : core.avatars.settings()),
    clearLogos: () => {
      const n = core.avatars.clearAuto();
      core.emit('change', core.store.recordChange('settings.updated', null, 'avatars', { avatars: true, auto: true }));
      return n;
    },
    /** Unread count on the taskbar button: `image` is the drawn badge (PNG data URL). */
    setBadge: (image: string | null, count: number) => ctx.setBadge(image, count),
    /** Show one message in its own window. */
    openMessageWindow: (id: number) => ctx.openMessageWindow(id),
    thread: (id: number) => core.store.search({ threadId: core.store.getSummary(id)?.threadId ?? '-', order: 'oldest', limit: 200 }).messages,
    contacts: (query: string) => core.ai.contacts({ query, limit: 8 }),

    // actions
    // Each also lands in the habit log (core.noteUserAction), from which rules are suggested.
    setFlags: async (ids: number[], change: FlagChange) => {
      const done = core.noteUserAction(ids, { flagged: change.flagged });
      const r = await user.setFlags(ids, change);
      done();
      return r;
    },
    move: async (ids: number[], destination: string) => {
      const done = core.noteUserAction(ids, { move: destination });
      const r = await user.move(ids, destination);
      done();
      return r;
    },
    deletePermanently: async (ids: number[]) => {
      const done = core.noteUserAction(ids, { deleted: true });
      const r = await user.deletePermanently(ids);
      done();
      return r;
    },
    emptyTrash: (accountId: string) => core.emptyTrash(accountId),
    purgeTrash: (accountId?: string) => core.purgeTrash(accountId),
    annotate: (messageId: number, scope: 'message' | 'thread', patch: AnnotationPatch) => user.annotate(messageId, scope, patch),
    createFolder: (accountId: string, path: string) => user.createFolder(accountId, path),
    renameFolder: (accountId: string, path: string, newPath: string) => user.renameFolder(accountId, path, newPath),

    // compose
    replyInput: (id: number, replyAll: boolean) => core.replyInput(id, { replyAll, text: '' }),
    forwardInput: (id: number) => core.forwardInput(id, [], { includeAttachments: true }),
    // replacesDraftId: the draft being edited; it is deleted once the new version is sent or saved
    send: async (input: SendInput, replacesDraftId?: number) => {
      const r = await user.send(input);
      if (r.status === 'sent') await dropDraft(replacesDraftId);
      return r;
    },
    saveDraft: async (input: SendInput, replacesDraftId?: number) => {
      const r = await user.saveDraft(input);
      await dropDraft(replacesDraftId);
      return r;
    },
    editDraftInput: (id: number) => core.draftInput(id),
    signatureFromSent: (accountId: string) => core.signatureFromSent(accountId),
    pickFiles: async () => {
      const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { properties: ['openFile', 'multiSelections'] });
      return r.canceled ? [] : r.filePaths.map((p) => ({ path: p, filename: basename(p) }));
    },

    // attachments
    openAttachment: async (id: number) => {
      const a = await core.getAttachment(id);
      const dir = join(core.dataDir, 'downloads');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${id}-${basename(a.filename).replace(/[<>:"/\\|?*]/g, '_')}`);
      writeFileSync(file, a.content);
      const err = await shell.openPath(file);
      if (err) throw new Error(err);
      return file;
    },
    saveAttachment: async (id: number) => {
      const a = await core.getAttachment(id);
      const r = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow()!, { defaultPath: a.filename });
      if (r.canceled || !r.filePath) return null;
      writeFileSync(r.filePath, a.content);
      return r.filePath;
    },
    /** Save several attachments into a folder the user picks; never overwrites (adds " (2)"…). */
    saveAttachments: async (ids: number[]) => {
      const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { properties: ['openDirectory', 'createDirectory'], title: 'Uložit přílohy do složky' });
      if (r.canceled || !r.filePaths[0]) return null;
      const dir = r.filePaths[0];
      const saved: string[] = [];
      for (const id of ids) {
        const a = await core.getAttachment(id);
        const clean = basename(a.filename).replace(/[<>:"/\\|?*]/g, '_') || `priloha-${id}`;
        const dot = clean.lastIndexOf('.');
        const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
        let file = join(dir, clean);
        for (let n = 2; existsSync(file); n++) file = join(dir, `${stem} (${n})${ext}`);
        writeFileSync(file, a.content);
        saved.push(file);
      }
      return { dir, count: saved.length };
    },
    /** Show a folder (or a file in it) in Explorer. */
    showInFolder: (path: string) => shell.showItemInFolder(path),
    appInfo: () => appInfo(core.dataDir),
    checkForUpdate: () => checkForUpdate(),
    openDataDir: async () => {
      const err = await shell.openPath(core.dataDir);
      if (err) throw new Error(err);
    },
    setNativeTheme: (mode: 'system' | 'light' | 'dark') => {
      nativeTheme.themeSource = mode;
    },
    /**
     * How a newsletter can be unsubscribed from, as the sender's headers say (asks the server for older mail).
     */
    unsubscribeInfo: (id: number) => core.unsubscribeInfo(id),
    setUnsubscribed: (id: number, what: 'done' | 'forget') => core.setUnsubscribed(id, what),
    /**
     * Unsubscribe from a newsletter: done right away when the sender supports one click, else its
     * web page opens in the browser, or (only a mailto address) a message to write is returned.
     */
    unsubscribe: async (id: number): Promise<{ kind: 'done' | 'opened'; url: string; refused?: boolean } | { kind: 'compose'; input: SendInput }> => {
      const r = await core.unsubscribe(id);
      if ('done' in r) return { kind: 'done', url: r.url };
      if ('open' in r) {
        if (!/^https?:/i.test(r.open)) throw new Error('Neplatný odkaz na odhlášení');
        await shell.openExternal(r.open);
        return { kind: 'opened', url: r.open, refused: r.refused };
      }
      const url = new URL(r.mailto);
      const to = decodeURIComponent(url.pathname);
      return {
        kind: 'compose',
        input: {
          accountId: r.accountId,
          to: [to],
          subject: url.searchParams.get('subject') || 'unsubscribe',
          text: url.searchParams.get('body') || '',
          includeSignature: false,
        },
      };
    },
    openExternal: (url: string) => {
      if (!/^(https?|mailto):/i.test(url)) throw new Error('Only http(s) and mailto links can be opened');
      return shell.openExternal(url);
    },

    // AI
    // playbook: guidelines for the AI and mail rules (the user edits directly; the AI only proposes)
    guidelines: () => core.playbook.listGuidelines(),
    createGuideline: (input: GuidelineInput) => {
      const g = core.playbook.createGuideline(input, 'vy');
      core.playbookChanged('guideline', g.id);
      return g;
    },
    updateGuideline: (id: number, patch: Partial<GuidelineInput>) => {
      const g = core.playbook.updateGuideline(id, patch, 'vy');
      core.playbookChanged('guideline', id);
      return g;
    },
    deleteGuideline: (id: number) => {
      core.playbook.deleteGuideline(id, 'vy');
      core.playbookChanged('guideline', id);
    },
    rules: () => core.playbook.listRules(),
    createRule: (input: RuleInput) => {
      const r = core.playbook.createRule(input, 'vy');
      core.playbookChanged('rule', r.id);
      return r;
    },
    updateRule: (id: number, patch: Partial<RuleInput>) => {
      const r = core.playbook.updateRule(id, patch, 'vy');
      core.playbookChanged('rule', id);
      return r;
    },
    deleteRule: (id: number) => {
      core.playbook.deleteRule(id, 'vy');
      core.playbookChanged('rule', id);
    },
    testRule: (input: Pick<RuleInput, 'match' | 'conditions' | 'accountId'>) => core.testRule(input),
    findFromSender: (q: { value: string; scope: 'address' | 'domain'; accountId?: string | null; where: 'inbox' | 'all' }) => core.findFromSender(q),
    runRuleOnInbox: (id: number) => core.runRuleOnInbox(id),
    playbookHistory: (kind: 'guideline' | 'rule', id: number) => core.playbook.listHistory(kind, id),
    /** Restore an earlier version (recreates the entity if it was deleted). */
    restoreVersion: (kind: 'guideline' | 'rule', id: number, version: number) => {
      const h = core.playbook.listHistory(kind, id).find((x) => x.version === version && x.snapshot);
      if (!h?.snapshot) throw new Error('Tato verze neexistuje');
      const by = `vy (obnovena verze ${version})`;
      let out: Guideline | Rule;
      if (kind === 'guideline') {
        const { title, body, scope, scopeValue, enabled } = h.snapshot as Guideline;
        out = core.playbook.getGuideline(id)
          ? core.playbook.updateGuideline(id, { title, body, scope, scopeValue, enabled }, by)
          : core.playbook.createGuideline({ title, body, scope, scopeValue, enabled }, by);
      } else {
        const { name, accountId, match, conditions, actions, stop, enabled } = h.snapshot as Rule;
        out = core.playbook.getRule(id)
          ? core.playbook.updateRule(id, { name, accountId, match, conditions, actions, stop, enabled }, by)
          : core.playbook.createRule({ name, accountId, match, conditions, actions, stop, enabled }, by);
      }
      core.playbookChanged(kind, out.id);
      return out;
    },
    // synchronization with the user's other computers (a shared folder)
    syncStatus: async () => {
      await ctx.sync.loadPassword();
      return ctx.sync.getStatus();
    },
    /** Sync password: with it, accounts (servers and passwords included) travel sealed. null = remove. */
    syncSetPassword: (password: string | null) => ctx.sync.setPassword(password),
    /** Add the chosen accounts that another computer shares. */
    syncAddAccounts: async (emails: string[]) => {
      const r = await ctx.sync.addSharedAccounts(emails);
      for (const a of r.added) core.sync(a.id).catch(() => undefined);
      if (r.added.length) core.startSync();
      return { ...r, status: ctx.sync.getStatus() };
    },
    syncConfigure: (patch: { folder?: string | null; deviceName?: string }) => ctx.sync.configure(patch),
    syncNow: async () => {
      const r = await ctx.sync.syncNow();
      return { ...r, status: ctx.sync.getStatus() };
    },
    /** Likely places for the shared folder on this computer (NAS drive Z:, Google Drive G:). */
    syncFolderCandidates: async () => {
      const places = [
        { path: 'Z:\\', label: 'Z: (NAS)' },
        { path: 'G:\\Můj disk', label: 'Google Disk (G:)' },
        { path: 'G:\\My Drive', label: 'Google Drive (G:)' },
      ];
      // Asynchronous: an unreachable network drive answers after many seconds.
      const there = await Promise.all(places.map((p) => stat(p.path).then(() => true, () => false)));
      return places.filter((_, i) => there[i]);
    },
    /** A folder on disk for a rule that saves attachments (e.g. P:\Faktury). */
    pickRuleFolder: async () => {
      const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { properties: ['openDirectory', 'createDirectory'], title: 'Složka pro ukládání příloh' });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickSyncFolder: async () => {
      const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { properties: ['openDirectory', 'createDirectory'], title: 'Složka pro synchronizaci' });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    // habits: rules suggested from what the user does with inbox mail
    habitSuggestions: () => core.habitSuggestions(),
    habitStats: () => ({ ...core.habits.stats(), settings: core.habits.settings() }),
    habitSettings: (patch: Partial<HabitSettings>) => {
      const s = core.habits.updateSettings(patch);
      core.habits.purge();
      return s;
    },
    dismissHabit: (key: string) => core.habits.dismiss(key),
    resetDismissedHabits: () => core.habits.resetDismissed(),
    clearHabits: () => core.habits.clear(),
    proposals: (status?: ProposalStatus) => core.playbook.listProposals(status, 100),
    decideProposal: (id: number, approve: boolean) => decideProposal(core, id, approve),
    exportPlaybook: async () => {
      const r = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow()!, {
        defaultPath: `emailapp-pokyny-a-pravidla-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return null;
      writeFileSync(r.filePath, JSON.stringify(core.playbook.exportAll(), null, 2));
      return r.filePath;
    },
    importPlaybook: async () => {
      const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      const out = core.playbook.importAll(JSON.parse(readFileSync(r.filePaths[0], 'utf8')), 'vy (import)');
      core.playbookChanged('import');
      return out;
    },
    approvals: (status?: ApprovalStatus) => core.ai.listApprovals(status, 100),
    decideApproval: (id: number, approve: boolean) => decideApproval(core, id, approve),
    audit: (opts: { limit?: number; actor?: 'ai' | 'user' } = {}) => core.ai.listAudit({ limit: opts.limit ?? 200, actor: opts.actor }),
    undo: (auditId: number) => user.undo(auditId),
    annotations: () => core.ai.listAnnotations({ limit: 200 }),
    // notes page: all notes with their message; tick off, snooze, delete
    notes: (filter: 'all' | 'todo' | 'reminders' | 'important' = 'all') => core.notesOverview(filter),
    updateNote: (note: { accountId: string; scope: 'message' | 'thread'; key: string }, patch: AnnotationPatch) => core.updateNote(note, patch, 'desktop'),
    // in-app chat (answers stream back as 'chat:event')
    chatProviders: () => ctx.chat.providers(),
    chatSend: (chatId: string, providerId: string, text: string, context?: ChatContext) => ctx.chat.send(chatId, providerId, text, context),
    chatStop: (chatId: string) => ctx.chat.stop(chatId),
    chatReset: (chatId: string) => ctx.chat.reset(chatId),
    mcpInfo: (): McpInfo => {
      const m = ctx.mcp();
      const token = mcpToken(core.dataDir);
      const url = m.url ?? 'http://127.0.0.1:47110/mcp';
      return {
        url: m.url,
        token,
        error: m.error,
        claudeCodeHttp: `claude mcp add --transport http mcp-mail-client ${url} --header "Authorization: Bearer ${token}"`,
        claudeCodeStdio: `claude mcp add mcp-mail-client${Object.entries(ctx.node.env ?? {})
          .map(([k, v]) => ` -e ${k}=${v}`)
          .join('')} -- "${ctx.node.command}" "${ctx.cliPath}" mcp`,
        claudeDesktopJson: JSON.stringify(
          { mcpServers: { 'mcp-mail-client': { command: ctx.node.command, args: [ctx.cliPath, 'mcp'], ...(ctx.node.env ? { env: ctx.node.env } : {}) } } },
          null,
          2,
        ),
      };
    },
  };
}

export type DesktopApi = ReturnType<typeof createApi>;
export type ApiMethod = keyof DesktopApi;
