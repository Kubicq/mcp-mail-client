import { app, BrowserWindow, clipboard, ipcMain, Notification, shell, nativeTheme, nativeImage, Menu } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { EmailCore } from '../core/core.js';
import { defaultDataDir } from '../core/core.js';
import { startHttpServer, findRunningDaemon, DEFAULT_PORT } from '../mcp/transport.js';
import { SafeStorageSecretStore } from './secrets.js';
import { createApi } from './api.js';
import { SyncService } from '../core/sync.js';
import { ChatService } from './chat.js';
import type { Change } from '../core/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env['EMAILAPP_DEV_URL'];

// Electron's own profile (the safeStorage encryption key in "Local State", localStorage, caches) lives in
// the data dir, not in a folder derived from the package/product name: renaming the app must never
// change the key that decrypts the saved passwords. Must run before anything touches userData.
app.setPath('userData', defaultDataDir());

if (!app.requestSingleInstanceLock()) app.quit();

// Windows routes a click on a notification to the app by this id; it must match the id of the Start
// menu shortcut the installer creates (electron-builder uses appId), or the click goes nowhere.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'app.mcpmailclient.desktop' : process.execPath);

let win: BrowserWindow | null = null;
let core: EmailCore;
let sync: SyncService | undefined;
let chat: ChatService | undefined;
let mcp: { url: string | null; error: string | null; close?: () => Promise<void> } = { url: null, error: null };

const webPreferences = () => ({ preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false });

/** Load the app page; `query` picks a mode (e.g. one message in its own window). */
function loadApp(w: BrowserWindow, query: Record<string, string> = {}) {
  if (DEV_URL) void w.loadURL(`${DEV_URL}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`);
  else void w.loadFile(join(here, '..', 'renderer', 'index.html'), { query });
}

/** Behaviour every app window shares: links go to the browser, hovered link address, link menu. */
function wireWindow(w: BrowserWindow) {
  // Links (also from inside email iframes) open in the system browser, never in the app.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (DEV_URL && url.startsWith(DEV_URL)) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });
  // Link under the mouse (also inside e-mails): shown at the bottom of the window, like in a browser.
  w.webContents.on('update-target-url', (_e, url) => w.webContents.send('app:hover-url', url));
  // Right click on a link: open it or copy its address. On selected text inside an e-mail: copy.
  // Elsewhere the app shows its own menus.
  w.webContents.on('context-menu', (_e, p) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    const link = p.linkURL;
    if (link && /^(https?|mailto):/i.test(link)) {
      const mail = /^mailto:/i.test(link);
      const address = mail ? decodeURIComponent(link.slice(7).split('?')[0]!) : link;
      items.push(
        { label: mail ? 'Napsat e-mail v poštovním programu' : 'Otevřít odkaz v prohlížeči', click: () => void shell.openExternal(link) },
        { label: mail ? 'Kopírovat e-mailovou adresu' : 'Kopírovat adresu odkazu', click: () => clipboard.writeText(address) },
      );
      if (p.linkText && p.linkText.trim() && p.linkText.trim() !== address) items.push({ label: 'Kopírovat text odkazu', click: () => clipboard.writeText(p.linkText.trim()) });
    }
    const inMail = !!p.frame && p.frame !== w.webContents.mainFrame;
    if (p.selectionText.trim() && (inMail || items.length)) {
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: 'Kopírovat', role: 'copy' });
    }
    if (inMail && !items.length) items.push({ label: 'Vybrat vše', role: 'selectAll' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'MCP Mail Client',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181d' : '#f6f7f9',
    webPreferences: webPreferences(),
  });
  wireWindow(win);
  loadApp(win);
  win.on('closed', () => (win = null));
}

/** One message in its own window (opened again = brought to front). */
const messageWindows = new Map<number, BrowserWindow>();
function openMessageWindow(messageId: number) {
  const open = messageWindows.get(messageId);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const w = new BrowserWindow({
    width: 960,
    height: 860,
    minWidth: 520,
    minHeight: 400,
    title: 'Zpráva – MCP Mail Client',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181d' : '#f6f7f9',
    webPreferences: webPreferences(),
  });
  wireWindow(w);
  loadApp(w, { message: String(messageId) });
  messageWindows.set(messageId, w);
  w.on('closed', () => messageWindows.delete(messageId));
}

/** Number of unread messages on the app's taskbar button (the picture is drawn by the page). */
function setBadge(image: string | null, count: number) {
  if (!win || process.platform !== 'win32') return;
  win.setOverlayIcon(image && count > 0 ? nativeImage.createFromDataURL(image) : null, count > 0 ? `${count} nepřečtených` : '');
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/**
 * Notifications still on screen or in the Windows notification center. Electron delivers a click only
 * while the Notification object is alive, so each is kept here (the newest ones) instead of being
 * left to the garbage collector.
 */
const live: Notification[] = [];

/** The app's own actions (as the user: audited, can be undone), for buttons in notifications. */
let userApi: ReturnType<typeof createApi> | undefined;

interface PopupButton {
  text: string;
  run: () => Promise<unknown> | unknown;
}

/**
 * Show a Windows notification; a click brings the app to the front and opens the message or page.
 * Buttons act right away without opening the app.
 */
function popup(title: string, body: string, open: { messageId?: number; view?: 'approvals' | 'notes' }, buttons: PopupButton[] = []) {
  const n = new Notification({ title, body, actions: buttons.map((b) => ({ type: 'button' as const, text: b.text })) });
  n.on('action', (e, index) => {
    live.splice(live.indexOf(n) >>> 0, 1);
    const b = buttons[(e as unknown as { actionIndex?: number }).actionIndex ?? index];
    if (!b) return;
    void Promise.resolve()
      .then(b.run)
      .catch((err: Error) => new Notification({ title: `${b.text}: nepovedlo se`, body: err.message }).show());
  });
  live.push(n);
  if (live.length > 100) live.shift();
  n.on('click', () => {
    live.splice(live.indexOf(n) >>> 0, 1);
    showWindow();
    if (!win) return;
    if (open.messageId) win.webContents.send('app:open-message', open.messageId);
    else if (open.view) win.webContents.send('app:open-view', open.view);
  });
  n.show();
}

/** Desktop notifications for new inbox mail (batched) and for sends waiting for approval. */
function notifier() {
  let pending: { id: number; subject: string }[] = [];
  let timer: NodeJS.Timeout | null = null;
  return (c: Change) => {
    if (c.kind === 'message.sent' && c.data['pendingApproval']) {
      popup('AI chce odeslat e-mail', `${c.data['subject'] ?? ''} – čeká na schválení`, { view: 'approvals' });
      return;
    }
    // `fresh: false` = first import or older mail filled in by sync, not newly arrived mail
    if (c.kind !== 'message.added' || c.data['folder'] !== 'INBOX' || c.data['fresh'] === false) return;
    pending.push({ id: Number(c.entityId), subject: String(c.data['subject'] ?? '') });
    if (timer) return;
    timer = setTimeout(() => {
      const n = pending.length;
      if (!win?.isFocused()) {
        // A click opens the newest of them.
        const newest = pending[pending.length - 1]!;
        const ids = pending.map((p) => p.id).filter(Boolean);
        const a = userApi;
        const buttons: PopupButton[] = !a
          ? []
          : n === 1
            ? [
                { text: 'Archivovat', run: () => a.move(ids, 'archive') },
                { text: 'Přečteno', run: () => a.setFlags(ids, { seen: true }) },
                { text: 'Smazat', run: () => a.move(ids, 'trash') },
              ]
            : [
                { text: 'Vše přečteno', run: () => a.setFlags(ids, { seen: true }) },
                { text: 'Archivovat vše', run: () => a.move(ids, 'archive') },
              ];
        popup(n === 1 ? 'Nový e-mail' : n < 5 ? `${n} nové e-maily` : `${n} nových e-mailů`, pending.slice(-3).reverse().map((p) => p.subject).join('\n'), { messageId: newest.id || undefined }, buttons);
      }
      pending = [];
      timer = null;
    }, 1500);
  };
}

/**
 * Reminders from notes: once a minute, show a Windows notification for each reminder whose time has
 * come (once per computer); clicking it opens the message.
 */
function startReminders(c: EmailCore): NodeJS.Timeout {
  const check = () => {
    try {
      for (const a of c.ai.dueReminders()) {
        c.ai.markReminded(a.accountId, a.scope, a.key);
        const m = c.noteMessage(a);
        popup(
          `Připomínka: ${m?.subject || a.summary || 'poznámka'}`,
          [a.todo && !a.todoDoneAt ? `☐ ${a.todo}` : '', a.summary ?? '', m?.from ? `Od ${m.from.name || m.from.address}` : ''].filter(Boolean).join('\n'),
          m ? { messageId: m.id } : { view: 'notes' },
          [
            { text: 'Odložit o hodinu', run: () => c.updateNote(a, { remindAt: new Date(Date.now() + 3600_000).toISOString() }, 'desktop') },
            ...(a.todo && !a.todoDoneAt ? [{ text: 'Hotovo', run: () => c.updateNote(a, { todoDoneAt: new Date().toISOString() }, 'desktop') }] : []),
          ],
        );
        c.emit('change', c.store.recordChange('annotation.updated', a.accountId, a.key, { reminded: true }));
      }
    } catch (e) {
      console.log('reminders failed', (e as Error).message);
    }
  };
  setTimeout(check, 5000);
  return setInterval(check, 60_000);
}

async function start() {
  const dataDir = defaultDataDir();
  core = new EmailCore({ dataDir, secrets: new SafeStorageSecretStore(dataDir), log: (m, e) => console.log(m, e ?? '') });

  // The desktop app is the MCP daemon: `emailapp mcp` (stdio) relays to it.
  const other = await findRunningDaemon(dataDir);
  if (other && other.pid !== process.pid) {
    mcp = { url: other.url, error: `MCP endpoint is served by another MCP Mail Client process (pid ${other.pid}); stop it so the app can own the connections.` };
  } else {
    try {
      const h = await startHttpServer(core, { port: Number(process.env['EMAILAPP_MCP_PORT'] ?? DEFAULT_PORT) });
      mcp = { url: h.info.url, error: null, close: h.close };
    } catch (e) {
      mcp = { url: null, error: (e as Error).message };
    }
  }

  // Installed copies have no `node` on PATH: the app's exe runs the CLI itself in Node mode.
  const node = app.isPackaged ? { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } : { command: 'node' };
  const cliPath = join(here, '..', 'cli', 'index.js');
  chat = new ChatService({ dataDir, cliPath, node, emit: (e) => win?.webContents.send('chat:event', e) });
  // Guidelines, rules and AI settings shared with the user's other computers through a folder.
  sync = new SyncService(core, { log: (m) => console.log(m) });
  const api = createApi(core, { mcp: () => mcp, cliPath, node, chat, sync, openMessageWindow, setBadge });
  userApi = api;
  for (const [name, fn] of Object.entries(api)) {
    ipcMain.handle(`api:${name}`, async (_e, ...args: unknown[]) => {
      try {
        return { ok: true, value: await (fn as (...a: unknown[]) => unknown)(...args) };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    });
  }
  const notify = notifier();
  core.on('change', (c) => {
    win?.webContents.send('core:change', c);
    notify(c);
  });

  Menu.setApplicationMenu(null);
  createWindow();
  core.startSync();
  sync.start();
  startReminders(core);
}

app.whenReady().then(start);
app.on('second-instance', () => showWindow());
app.on('window-all-closed', () => app.quit());
app.on('before-quit', async (e) => {
  if (!core) return;
  e.preventDefault();
  const c = core;
  core = undefined as unknown as EmailCore;
  chat?.stopAll();
  sync?.stop();
  await mcp.close?.().catch(() => undefined);
  await c.close().catch(() => undefined);
  app.exit(0);
});
