import { BrowserWindow, dialog, nativeTheme, shell } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Agent, decide, decideApproval } from '../core/agent.js';
import type { EmailCore, FlagChange } from '../core/core.js';
import type { AnnotationPatch, ApprovalStatus } from '../core/ai-store.js';
import type { Account, AccountSettings, AiPolicy, NewAccountInput, SearchQuery, SendInput } from '../core/types.js';
import { mcpToken } from '../mcp/transport.js';
import type { ChatContext, ChatService } from './chat.js';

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
  ctx: { mcp: () => { url: string | null; error: string | null }; cliPath: string; node: NodeCommand; chat: ChatService },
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
    message: async (id: number) => ({ ...(await core.getMessage(id)), annotations: user.annotationsFor(id) }),
    thread: (id: number) => core.store.search({ threadId: core.store.getSummary(id)?.threadId ?? '-', order: 'oldest', limit: 200 }).messages,
    contacts: (query: string) => core.ai.contacts({ query, limit: 8 }),

    // actions
    setFlags: (ids: number[], change: FlagChange) => user.setFlags(ids, change),
    move: (ids: number[], destination: string) => user.move(ids, destination),
    deletePermanently: (ids: number[]) => user.deletePermanently(ids),
    annotate: (messageId: number, scope: 'message' | 'thread', patch: AnnotationPatch) => user.annotate(messageId, scope, patch),
    createFolder: (accountId: string, path: string) => user.createFolder(accountId, path),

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
    setNativeTheme: (mode: 'system' | 'light' | 'dark') => {
      nativeTheme.themeSource = mode;
    },
    openExternal: (url: string) => {
      if (!/^(https?|mailto):/i.test(url)) throw new Error('Only http(s) and mailto links can be opened');
      return shell.openExternal(url);
    },

    // AI
    approvals: (status?: ApprovalStatus) => core.ai.listApprovals(status, 100),
    decideApproval: (id: number, approve: boolean) => decideApproval(core, id, approve),
    audit: (opts: { limit?: number; actor?: 'ai' | 'user' } = {}) => core.ai.listAudit({ limit: opts.limit ?? 200, actor: opts.actor }),
    undo: (auditId: number) => user.undo(auditId),
    annotations: () => core.ai.listAnnotations({ limit: 200 }),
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
