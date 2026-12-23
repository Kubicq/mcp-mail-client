import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, onChange, onHoverUrl, onOpenMessage, onOpenView, type AccountView, type FolderView, type MessageSummary, type SendInput } from './api.js';
import { comboOf, keymap, useShortcuts } from './shortcuts.js';
import { Sidebar, type Mailbox, type TagInfo } from './Sidebar.js';
import { MessageList, unsubscribedText, type Filters } from './MessageList.js';
import { Reader } from './Reader.js';
import { Compose } from './Compose.js';
import { Settings, openChapter } from './Settings.js';
import { Approvals, Activity } from './AiViews.js';
import { Playbook } from './Playbook.js';
import { Notes, useDueNotes } from './Notes.js';
import { ChatPanel } from './ChatPanel.js';
import { Splitter } from './Splitter.js';
import { NewFolderDialog, RenameFolderDialog } from './FolderSelect.js';
import { TagDialog } from './TagDialog.js';
import { useLayout } from './layout.js';
import type { SortKey } from '../core/types.js';
import { ContextMenu, type MenuItem } from './ContextMenu.js';
import { QuickRuleDialog, domainOf, type QuickRuleRequest } from './QuickRule.js';
import { FOLDER_LABEL, folderLabels } from './util.js';

export type View = { kind: 'mail' } | { kind: 'settings' } | { kind: 'approvals' } | { kind: 'activity' } | { kind: 'playbook' } | { kind: 'notes' };

const PAGE = 100;

/** Set when this window shows a single message on its own (opened from the main window). */
const STANDALONE = Number(new URLSearchParams(location.search).get('message')) || null;

export function App() {
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [folders, setFolders] = useState<Record<string, FolderView[]>>({});
  const [tags, setTags] = useState<TagInfo[]>([]);
  const [view, setView] = useState<View>({ kind: 'mail' });
  const [mailbox, setMailbox] = useState<Mailbox>({ folder: 'inbox' });
  /** Folder to return to when a tag view is closed. */
  const lastFolder = useRef<Mailbox>({ folder: 'inbox' });
  const [filters, setFilters] = useState<Filters>({ text: '' });
  const [list, setList] = useState<{ total: number; messages: MessageSummary[] }>({ total: 0, messages: [] });
  const [limit, setLimit] = useState(PAGE);
  const [sortKey, sortOrder] = useLayout().sort.split(':');
  const [selected, setSelected] = useState<number[]>([]);
  const [activeId, setActiveId] = useState<number | null>(STANDALONE);
  const [compose, setComposeState] = useState<SendInput | null>(null);
  /** Draft being edited in the compose window: it is replaced once the new version is sent or saved. */
  const [editingDraft, setEditingDraft] = useState<number | null>(null);
  const setCompose = (input: SendInput | null, draftId: number | null = null) => {
    setComposeState(input);
    setEditingDraft(input ? draftId : null);
  };
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [version, setVersion] = useState<string>();
  const [updateAvailable, setUpdateAvailable] = useState<string | null>(null);
  useEffect(() => {
    void api.appInfo().then((i) => setVersion(i.version));
    // One quiet check per start; details and a manual check are in Nastavení → O aplikaci.
    void api.checkForUpdate().then((u) => setUpdateAvailable(u.newer ? u.latest : null)).catch(() => undefined);
  }, []);
  const openAbout = () => {
    openChapter('about');
    setView({ kind: 'settings' });
    setTimeout(() => document.getElementById('about')?.scrollIntoView({ behavior: 'smooth' }), 150);
  };
  const [toast, setToast] = useState<{ text: string; undo?: number; error?: boolean } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const toastTimer = useRef<number>(0);

  const notify = useCallback((text: string, opts: { undo?: number; error?: boolean } = {}) => {
    setToast({ text, ...opts });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), opts.error ? 8000 : 5000);
  }, []);
  const guard = useCallback(
    async <T,>(p: Promise<T>, okText?: string): Promise<T | undefined> => {
      try {
        const r = await p;
        const undo = (r as { auditId?: number } | undefined)?.auditId;
        if (okText) notify(okText, { undo });
        return r;
      } catch (e) {
        notify((e as Error).message, { error: true });
        return undefined;
      }
    },
    [notify],
  );

  const loadAccounts = useCallback(async () => {
    const accs = await api.listAccounts();
    setAccounts(accs);
    const f: Record<string, FolderView[]> = {};
    for (const a of accs) f[a.id] = await api.folders(a.id);
    setFolders(f);
    setTags(await api.tags());
    setPendingApprovals((await api.approvals('pending')).length + (await api.proposals('pending')).length);
    if (!accs.length) setView({ kind: 'settings' });
  }, []);

  const loadList = useCallback(async () => {
    const r = await api.search({
      accountId: mailbox.accountId,
      folder: mailbox.tag || (filters.text && filters.everywhere) ? undefined : mailbox.folder,
      keyword: mailbox.tag,
      text: filters.text || undefined,
      unread: filters.unread || undefined,
      flagged: filters.flagged || undefined,
      hasAttachment: filters.attachments || undefined,
      sort: sortKey as SortKey,
      order: sortOrder as 'newest' | 'oldest',
      limit,
    });
    setList(r);
  }, [mailbox, filters, limit, sortKey, sortOrder]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);
  useEffect(() => {
    void loadList();
  }, [loadList]);

  // Live updates from sync / AI: refresh lists, debounced.
  useEffect(() => {
    let t = 0;
    return onChange((c) => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        void loadList();
        if (c.kind.startsWith('account') || c.kind.startsWith('folder') || c.kind.startsWith('message') || c.kind === 'playbook.updated') void loadAccounts();
      }, 300);
    });
  }, [loadList, loadAccounts]);

  const openMailbox = (m: Mailbox) => {
    if (!m.tag) lastFolder.current = m;
    setMailbox(m);
    setView({ kind: 'mail' });
    setSelected([]);
    setActiveId(null);
    setLimit(PAGE);
  };
  const openTag = (tag: string) => openMailbox({ folder: '', tag });
  /** Open one message in the reader (from a note or a reminder notification). */
  const openMessage = useCallback((id: number) => {
    setView({ kind: 'mail' });
    setSelected([id]);
    setActiveId(id);
  }, []);
  useEffect(() => onOpenMessage(openMessage), [openMessage]);
  useEffect(() => onOpenView((kind) => setView({ kind })), []);
  // Unread mail in the inboxes of all accounts, as a red number on the app's taskbar button.
  const unreadInbox = Object.values(folders)
    .flat()
    .filter((f) => f.specialUse === 'inbox')
    .reduce((s, f) => s + (f.unread ?? 0), 0);
  useEffect(() => {
    if (STANDALONE) return;
    void api.setBadge(unreadInbox > 0 ? drawBadge(unreadInbox) : null, unreadInbox).catch(() => undefined);
  }, [unreadInbox]);
  const dueNotes = useDueNotes();
  const closeTag = () => openMailbox(lastFolder.current);
  const filtersOn = !!(filters.text || filters.unread || filters.flagged || filters.attachments);
  const clearFilters = () => {
    setFilters({ text: '' });
    setLimit(PAGE);
  };

  const ids = selected.length ? selected : activeId ? [activeId] : [];
  const nextAfter = (gone: number[]) => {
    // A message window has nothing to show once its message is moved or deleted.
    if (STANDALONE) return void setTimeout(() => window.close(), 600);
    const idx = list.messages.findIndex((m) => m.id === activeId);
    const rest = list.messages.filter((m) => !gone.includes(m.id));
    const next = rest[Math.min(Math.max(idx, 0), rest.length - 1)];
    setActiveId(next?.id ?? null);
    setSelected([]);
  };

  const actions = useMemo(
    () => ({
      move: async (dest: string, label: string) => {
        if (!ids.length) return;
        const r = await guard(api.move(ids, dest), `${label}: ${ids.length}`);
        if (r) nextAfter(ids);
      },
      flag: (change: Parameters<typeof api.setFlags>[1], label?: string) => ids.length && guard(api.setFlags(ids, change), label),
      deleteForever: async () => {
        if (!ids.length || !confirm(`Trvale smazat ${ids.length} zpráv? Tuto akci nelze vrátit.`)) return;
        const r = await guard(api.deletePermanently(ids), 'Smazáno');
        if (r) nextAfter(ids);
      },
      /** Delete key / trash button: messages already in Trash are deleted for good, others moved to Trash. */
      trash: async () => {
        if (!ids.length) return;
        const inTrash = STANDALONE
          ? (await guard(api.message(STANDALONE)))?.folderSpecialUse === 'trash'
          : ids.every((id) => list.messages.find((m) => m.id === id)?.folderSpecialUse === 'trash');
        if (!inTrash) {
          const r = await guard(api.move(ids, 'trash'), `Přesunuto do koše: ${ids.length}`);
          if (r) nextAfter(ids);
          return;
        }
        if (!confirm(`Trvale smazat ${ids.length} ${ids.length === 1 ? 'zprávu' : ids.length < 5 ? 'zprávy' : 'zpráv'}? Tuto akci nelze vrátit.`)) return;
        const r = await guard(api.deletePermanently(ids), `Trvale smazáno: ${ids.length}`);
        if (r) nextAfter(ids);
      },
      reply: async (all: boolean) => activeId && setCompose((await guard(api.replyInput(activeId, all))) ?? null),
      forward: async () => activeId && setCompose((await guard(api.forwardInput(activeId))) ?? null),
      /** Open the tag editor for the selected messages (or the open one). */
      editTags: async () => {
        if (!ids.length) return;
        const keywords = await Promise.all(
          ids.map(async (id) => list.messages.find((m) => m.id === id)?.flags.keywords ?? (await guard(api.message(id)))?.flags.keywords ?? []),
        );
        setTagEdit({ ids: [...ids], keywords });
      },
      editDraft: async () => {
        if (!activeId) return;
        const input = await guard(api.editDraftInput(activeId));
        if (input) setCompose(input, activeId);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids.join(','), activeId, list],
  );

  /**
   * Unsubscribe from the newsletter a message came from, after asking: one click is done right
   * away, otherwise the sender's page opens in the browser, or a message to its address is written.
   */
  const unsubscribe = useCallback(
    async (m: Pick<MessageSummary, 'id' | 'from' | 'unsubscribe'>) => {
      if (!m.unsubscribe) return;
      const u = await guard(api.unsubscribeInfo(m.id));
      if (!u) return;
      const sender = m.from ? m.from.name || m.from.address : 'tohoto odesílatele';
      let host = '';
      try {
        host = u.url ? new URL(u.url).host : '';
      } catch {
        /* shown without the host */
      }
      const how =
        u.oneClick && u.url
          ? 'Odesílatel podporuje odhlášení jedním kliknutím: odhlášení se odešle hned.'
          : u.url
            ? `Otevře se stránka odesílatele v prohlížeči${host ? ` (${host})` : ''}, kde odhlášení dokončíte.${u.fromBody ? ' Odkaz byl nalezen v textu zprávy.' : ''}`
            : `Otevře se nová zpráva na ${u.mailto!.replace(/^mailto:/i, '').split('?')[0]}, kterou odešlete.`;
      if (!confirm(`Odhlásit odběr od ${sender}?\n\n${how}`)) return;
      const r = await guard(api.unsubscribe(m.id));
      if (!r) return;
      if (r.kind === 'done') notify(`Odhlášení od ${sender} odesláno, server ho přijal`);
      else if (r.kind === 'opened')
        notify(r.refused ? 'Odhlášení jedním kliknutím server nepotvrdil, dokončete ho na otevřené stránce' : 'Stránka pro odhlášení je otevřená v prohlížeči, dokončete ho tam');
      else if (r.kind === 'compose') setCompose(r.input);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [guard, notify],
  );

  // ---------------------------------------------------- right-click menu
  const [ctx, setCtx] = useState<{ x: number; y: number; id: number } | null>(null);
  const [unsubCtx, setUnsubCtx] = useState<{ x: number; y: number; m: MessageSummary } | null>(null);
  const [quickRule, setQuickRule] = useState<QuickRuleRequest | null>(null);
  const [newFolderFor, setNewFolderFor] = useState<string | null>(null);
  const [tagEdit, setTagEdit] = useState<{ ids: number[]; keywords: string[][] } | null>(null);
  const [folderCtx, setFolderCtx] = useState<{ x: number; y: number; accountId: string; folder: FolderView } | null>(null);
  const [renaming, setRenaming] = useState<{ accountId: string; folder: FolderView } | null>(null);

  const folderMenu = (c: NonNullable<typeof folderCtx>): MenuItem[] => {
    const f = c.folder;
    return [
      { kind: 'header', label: f.specialUse ? (FOLDER_LABEL[f.specialUse] ?? f.name) : f.name },
      { label: 'Otevřít', onSelect: () => openMailbox({ accountId: c.accountId, folder: f.path }) },
      f.specialUse || f.path.toUpperCase() === 'INBOX'
        ? { label: 'Přejmenovat… (systémovou složku nejde)', disabled: true, onSelect: () => undefined }
        : { label: 'Přejmenovat…', onSelect: () => setRenaming({ accountId: c.accountId, folder: f }) },
    ];
  };
  /** A newsletter already unsubscribed from: what happened and what can be done about it. */
  const unsubscribedItems = (m: MessageSummary): MenuItem[] => {
    const u = m.unsubscribed;
    if (!u) return [];
    const items: MenuItem[] = [
      { kind: 'header', label: unsubscribedText(u).title },
      { label: u.state === 'pending' ? 'Dokončit odhlášení…' : 'Zkusit odhlásit znovu…', onSelect: () => void unsubscribe(m) },
    ];
    if (u.state === 'pending') items.push({ label: 'Označit jako odhlášené', onSelect: () => void guard(api.setUnsubscribed(m.id, 'done')) });
    const from = m.from;
    if (from) items.push({ label: 'Automaticky mazat od odesílatele…', danger: true, onSelect: () => setQuickRule({ from, accountId: m.accountId, scope: 'address', action: 'trash', mode: 'rule' }) });
    items.push({ kind: 'separator' }, { label: 'Zapomenout odhlášení', onSelect: () => void guard(api.setUnsubscribed(m.id, 'forget')) });
    return items;
  };
  const closeCtx = useCallback(() => setCtx(null), []);

  const openContextMenu = (e: React.MouseEvent, m: MessageSummary) => {
    e.preventDefault();
    // Right-click on a message outside the selection acts on that message alone.
    if (!selected.includes(m.id)) {
      setSelected([]);
      setActiveId(m.id);
    }
    setCtx({ x: e.clientX, y: e.clientY, id: m.id });
  };

  const menuItems = (id: number): MenuItem[] => {
    const m = list.messages.find((x) => x.id === id);
    if (!m) return [];
    const multi = selected.length > 1 && selected.includes(id);
    const n = multi ? selected.length : 1;
    const use = m.folderSpecialUse;
    const own = accounts.some((a) => a.email === m.from?.address.toLowerCase());
    const items: MenuItem[] = [];
    if (multi) items.push({ kind: 'header', label: `${n} vybraných zpráv` });
    if (!multi) {
      if (use === 'drafts') items.push({ label: 'Upravit koncept', hint: 'Enter', onSelect: () => void actions.editDraft() });
      else
        items.push(
          { label: 'Odpovědět', hint: 'R', onSelect: () => void actions.reply(false) },
          { label: 'Odpovědět všem', hint: 'A', onSelect: () => void actions.reply(true) },
        );
      items.push({ label: 'Přeposlat', hint: 'F', onSelect: () => void actions.forward() }, { kind: 'separator' });
    }
    items.push(
      m.flags.seen
        ? { label: 'Označit jako nepřečtené', hint: 'U', onSelect: () => void actions.flag({ seen: false }) }
        : { label: 'Označit jako přečtené', onSelect: () => void actions.flag({ seen: true }) },
      m.flags.flagged
        ? { label: 'Odebrat hvězdičku', hint: 'S', onSelect: () => void actions.flag({ flagged: false }) }
        : { label: 'Přidat hvězdičku', hint: 'S', onSelect: () => void actions.flag({ flagged: true }) },
      { kind: 'separator' },
    );
    {
      // Tags: every tag in use, ticked when all the messages acted on have it; one click adds or removes it.
      const acted = multi ? list.messages.filter((x) => selected.includes(x.id)) : [m];
      const has = (t: string) => acted.every((x) => x.flags.keywords.some((k) => k.toLowerCase() === t.toLowerCase()));
      items.push({
        kind: 'submenu',
        label: 'Štítky',
        items: [
          ...tags.map((t): MenuItem => ({
            label: `${has(t.name) ? '✓' : ' '} ${t.name}`,
            onSelect: () => void actions.flag(has(t.name) ? { removeKeywords: [t.name] } : { addKeywords: [t.name] }, has(t.name) ? `Štítek ${t.name} odebrán` : `Štítek ${t.name} přidán`),
          })),
          ...(tags.length ? [{ kind: 'separator' } as MenuItem] : []),
          { label: tags.length ? 'Upravit štítky…' : 'Přidat štítek…', hint: 'L', onSelect: () => void actions.editTags() },
        ],
      });
    }
    const labels = folderLabels(folders[m.accountId] ?? []);
    const targets = (folders[m.accountId] ?? []).filter((f) => f.path !== m.folder && f.specialUse !== 'drafts' && f.specialUse !== 'sent');
    items.push({
      kind: 'submenu',
      label: 'Přesunout do',
      items: targets.length
        ? targets.map((f) => {
            const label = labels.get(f.path) ?? f.path;
            return { label, onSelect: () => void actions.move(f.path, `Přesunuto do ${label}`) };
          })
        : [{ kind: 'header', label: 'Žádná jiná složka' }],
    });
    const moveMenu = items[items.length - 1];
    if (moveMenu && moveMenu.kind === 'submenu') moveMenu.items.push({ kind: 'separator' }, { label: '+ Nová složka…', onSelect: () => setNewFolderFor(m.accountId) });
    if (use === 'junk' || use === 'trash' || use === 'archive') items.push({ label: 'Vrátit do Doručených', onSelect: () => void actions.move('inbox', 'Vráceno do Doručených') });
    if (use !== 'archive') items.push({ label: 'Archivovat', hint: 'E', onSelect: () => void actions.move('archive', 'Archivováno') });
    if (use !== 'junk') items.push({ label: 'Označit jako spam', hint: '!', onSelect: () => void actions.move('junk', 'Označeno jako spam') });
    items.push({ label: use === 'trash' ? `Smazat trvale${n > 1 ? ` (${n})` : ''}` : `Smazat${n > 1 ? ` (${n})` : ''}`, hint: 'Del', danger: true, onSelect: () => void actions.trash() });
    if (!multi && m.unsubscribe)
      items.push(
        m.unsubscribed
          ? { kind: 'submenu', label: `Odběr: ${unsubscribedText(m.unsubscribed).label.toLowerCase()}`, items: unsubscribedItems(m) }
          : { label: 'Odhlásit odběr…', onSelect: () => void unsubscribe(m) },
      );
    if (!multi && m.from && !own) {
      const from = m.from;
      const open = (scope: 'address' | 'domain', action: QuickRuleRequest['action'], mode: 'once' | 'rule') => () => setQuickRule({ from, accountId: m.accountId, scope, action, mode });
      const dom = domainOf(from.address);
      items.push(
        { kind: 'separator' },
        {
          kind: 'submenu',
          label: 'Vše od odesílatele',
          items: [
            { kind: 'header', label: from.address },
            { label: 'Přesunout do…', onSelect: open('address', 'move', 'once') },
            { label: 'Archivovat', onSelect: open('address', 'archive', 'once') },
            { label: 'Smazat', danger: true, onSelect: open('address', 'trash', 'once') },
            { label: 'Označit jako přečtené', onSelect: open('address', 'read', 'once') },
            { kind: 'header', label: dom },
            { label: 'Přesunout do…', onSelect: open('domain', 'move', 'once') },
            { label: 'Archivovat', onSelect: open('domain', 'archive', 'once') },
            { label: 'Smazat', danger: true, onSelect: open('domain', 'trash', 'once') },
            { label: 'Označit jako přečtené', onSelect: open('domain', 'read', 'once') },
          ],
        },
        {
          kind: 'submenu',
          label: 'Vytvořit pravidlo',
          items: [
            { label: `Vše od ${from.address} přesouvat do…`, onSelect: open('address', 'move', 'rule') },
            { label: `Vše od ${from.address} mazat`, onSelect: open('address', 'trash', 'rule') },
            { kind: 'separator' },
            { label: `Vše z ${dom} přesouvat do…`, onSelect: open('domain', 'move', 'rule') },
            { label: `Vše z ${dom} mazat`, onSelect: open('domain', 'trash', 'rule') },
            { kind: 'separator' },
            { label: 'Jiné pravidlo…', onSelect: () => setView({ kind: 'playbook' }) },
          ],
        },
      );
    }
    return items;
  };

  const newMessage = () => {
    const acc = mailbox.accountId ?? accounts[0]?.id;
    if (!acc) return setView({ kind: 'settings' });
    setCompose({ accountId: acc, to: [], subject: '', text: '' });
  };

  const syncNow = async () => {
    setSyncing(true);
    const r = await guard(api.sync());
    setSyncing(false);
    const errs = r?.flatMap((x) => x.errors) ?? [];
    if (errs.length) notify(`Synchronizace: ${errs[0]}`, { error: true });
    void loadAccounts();
  };

  // Where the user last clicked: Ctrl+A selects all messages unless that was inside the reader
  // (there it keeps selecting the message text).
  const lastClickInReader = useRef(false);
  /** Keyboard selection (Shift+arrows): where it started and where it ends now. */
  const selAnchor = useRef<number | null>(null);
  const selCursor = useRef<number | null>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      lastClickInReader.current = e.target instanceof Element && !!e.target.closest('.reader');
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, []);

  // Keyboard shortcuts (set in Settings; ignored while typing).
  const shortcuts = useShortcuts();
  useEffect(() => {
    const keys = keymap(shortcuts, 'mail');
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, textarea, select, [contenteditable]') || compose) return;
      const combo = comboOf(e);
      const msgs = list.messages;
      const i = msgs.findIndex((m) => m.id === activeId);
      const go = (d: number) => {
        const n = msgs[Math.min(Math.max(i + d, 0), msgs.length - 1)];
        if (n) {
          setActiveId(n.id);
          setSelected([]);
        }
      };
      /**
       * Shift+arrow: grow or shrink the selection from a fixed anchor, like Shift+click. The open
       * message stays where it is (moving it would mark every message passed over as read).
       */
      const extend = (d: number) => {
        const idx = (id: number | null) => (id === null ? -1 : msgs.findIndex((m) => m.id === id));
        let anchor = idx(selAnchor.current);
        let cursor = idx(selCursor.current);
        if (selected.length > 1 && (anchor < 0 || cursor < 0 || !selected.includes(msgs[anchor]!.id) || !selected.includes(msgs[cursor]!.id))) {
          // A selection made with the mouse: extend it from its far end.
          const at = selected.map(idx).filter((x) => x >= 0).sort((a, b) => a - b);
          [anchor, cursor] = d > 0 ? [at[0]!, at[at.length - 1]!] : [at[at.length - 1]!, at[0]!];
        } else if (selected.length <= 1) {
          anchor = cursor = selected.length === 1 ? idx(selected[0]!) : i;
        }
        if (anchor < 0 || cursor < 0) return;
        const next = Math.min(Math.max(cursor + d, 0), msgs.length - 1);
        const [a, b] = [anchor, next].sort((x, y) => x - y);
        selAnchor.current = msgs[anchor]!.id;
        selCursor.current = msgs[next]!.id;
        setSelected(msgs.slice(a, b! + 1).map((m) => m.id));
        document.querySelector(`.rows [data-id="${msgs[next]!.id}"]`)?.scrollIntoView({ block: 'nearest' });
      };
      const run: Record<string, (() => void) | undefined> = {
        next: () => go(1),
        prev: () => go(-1),
        extendNext: msgs.length ? () => extend(1) : undefined,
        extendPrev: msgs.length ? () => extend(-1) : undefined,
        first: () => go(-msgs.length),
        last: () => go(msgs.length),
        // in the reader, select-all selects its text as usual
        selectAll: lastClickInReader.current || !msgs.length ? undefined : () => setSelected(msgs.map((m) => m.id)),
        archive: () => void actions.move('archive', 'Archivováno'),
        trash: () => void actions.trash(),
        junk: () => void actions.move('junk', 'Označeno jako spam'),
        reply: () => void actions.reply(false),
        replyAll: () => void actions.reply(true),
        forward: () => void actions.forward(),
        flag: () => void actions.flag({ flagged: !msgs[i]?.flags.flagged }),
        tags: () => void actions.editTags(),
        unread: () => void actions.flag({ seen: false }),
        read: () => void actions.flag({ seen: true }),
        compose: newMessage,
        search: () => document.getElementById('search')?.focus(),
        sync: () => void syncNow(),
        // opens a draft for editing; on anything else the key keeps its normal meaning (e.g. a focused button)
        editDraft: msgs[i]?.folderSpecialUse === 'drafts' && !t?.closest('button') ? () => void actions.editDraft() : undefined,
      };
      const fixed: Record<string, (() => void) | undefined> = {
        Escape: () => (selected.length ? setSelected([]) : mailbox.tag ? closeTag() : filtersOn ? clearFilters() : undefined),
      };
      const id = combo ? keys.get(combo) : undefined;
      const fn = (id ? run[id] : undefined) ?? (combo ? fixed[combo] : undefined);
      if (fn && view.kind === 'mail') {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const layout = useLayout();
  const layoutVars = {
    '--sidebar-w': `${layout.sidebarWidth}px`,
    '--list-w': `${layout.listWidth}px`,
    '--list-h': `${layout.listHeight}px`,
    '--chat-w': `${layout.chatWidth}px`,
  } as React.CSSProperties;

  return (
    <div className={`app ${chatOpen ? 'with-chat' : ''} layout-${layout.orientation} ${STANDALONE ? 'standalone' : ''}`} style={layoutVars}>
      {!STANDALONE && (<>
      <Sidebar
        accounts={accounts}
        folders={folders}
        tags={tags}
        mailbox={mailbox}
        view={view}
        pendingApprovals={pendingApprovals}
        dueNotes={dueNotes}
        syncing={syncing}
        onMailbox={openMailbox}
        onView={setView}
        onCompose={newMessage}
        onSync={syncNow}
        chatOpen={chatOpen}
        onToggleChat={() => setChatOpen((o) => !o)}
        version={version}
        updateAvailable={updateAvailable}
        onAbout={openAbout}
        openAt={(() => {
          const m = activeId ? list.messages.find((x) => x.id === activeId) : undefined;
          return m ? { accountId: m.accountId, folder: m.folder } : undefined;
        })()}
        onFolderMenu={(e, accountId, folder) => {
          e.preventDefault();
          setFolderCtx({ x: e.clientX, y: e.clientY, accountId, folder });
        }}
      />
      <Splitter size="sidebarWidth" axis="x" label="Šířka postranního panelu" />
      </>)}
      <main className="main">
      {view.kind === 'mail' && (
        <div className={`mail-area ${layout.orientation}`}>
          {!STANDALONE && (<>
          <MessageList
            list={list}
            accounts={accounts}
            mailbox={mailbox}
            folders={folders}
            filters={filters}
            onFilters={(f) => {
              setFilters(f);
              setLimit(PAGE);
            }}
            selected={selected}
            activeId={activeId}
            onSelect={setSelected}
            onOpen={(id) => {
              setActiveId(id);
              setSelected([]);
            }}
            onMore={() => setLimit((l) => l + PAGE)}
            onBulk={actions}
            onTag={openTag}
            onCloseTag={closeTag}
            onClearFilters={clearFilters}
            onContextMenu={openContextMenu}
            onUnsubscribe={unsubscribe}
            onUnsubscribeStatus={(e, m) => setUnsubCtx({ x: e.clientX, y: e.clientY, m })}
            guard={guard}
            onAccountsChanged={loadAccounts}
          />
          {layout.orientation === 'columns' ? (
            <Splitter size="listWidth" axis="x" label="Šířka seznamu zpráv" />
          ) : (
            <Splitter size="listHeight" axis="y" label="Výška seznamu zpráv" />
          )}
          </>)}
          <Reader
            key={activeId ?? 'none'}
            messageId={activeId}
            selectedCount={selected.length}
            accounts={accounts}
            folders={folders}
            actions={actions}
            guard={guard}
            onTag={STANDALONE ? () => undefined : openTag}
            onQuickRule={setQuickRule}
            onOpenMessage={openMessage}
            standalone={!!STANDALONE}
          />
        </div>
      )}
      {view.kind === 'settings' && <Settings accounts={accounts} onChanged={loadAccounts} guard={guard} notify={(t) => notify(t)} />}
      {view.kind === 'approvals' && <Approvals guard={guard} onChanged={loadAccounts} accounts={accounts} />}
      {view.kind === 'playbook' && <Playbook accounts={accounts} folders={folders} guard={guard} />}
      {view.kind === 'activity' && <Activity guard={guard} />}
      {view.kind === 'notes' && <Notes guard={guard} onOpen={openMessage} />}
      </main>
      {chatOpen && !STANDALONE && <Splitter size="chatWidth" axis="x" direction={-1} label="Šířka chatu" />}
      {!STANDALONE && (
        <ChatPanel
          open={chatOpen}
          onClose={() => setChatOpen(false)}
          context={activeId ? { messageId: activeId, subject: list.messages.find((m) => m.id === activeId)?.subject } : {}}
        />
      )}
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={menuItems(ctx.id)} onClose={closeCtx} />}
      {unsubCtx && <ContextMenu x={unsubCtx.x} y={unsubCtx.y} items={unsubscribedItems(unsubCtx.m)} onClose={() => setUnsubCtx(null)} />}
      {folderCtx && <ContextMenu x={folderCtx.x} y={folderCtx.y} items={folderMenu(folderCtx)} onClose={() => setFolderCtx(null)} />}
      {renaming && (
        <RenameFolderDialog
          accountId={renaming.accountId}
          folder={renaming.folder}
          folders={folders[renaming.accountId] ?? []}
          guard={guard}
          onRenamed={(path) => {
            if (mailbox.accountId === renaming.accountId && mailbox.folder === renaming.folder.path) openMailbox({ accountId: renaming.accountId, folder: path });
          }}
          onClose={() => setRenaming(null)}
        />
      )}
      {tagEdit && (
        <TagDialog
          keywords={tagEdit.keywords}
          known={tags.map((t) => t.name)}
          onApply={(change) => guard(api.setFlags(tagEdit.ids, change), 'Štítky uloženy')}
          onClose={() => setTagEdit(null)}
        />
      )}
      {newFolderFor && (
        <NewFolderDialog
          accountId={newFolderFor}
          folders={folders[newFolderFor] ?? []}
          guard={guard}
          title={`Nová složka – přesunout ${selected.length > 1 ? `${selected.length} zpráv` : 'zprávu'}`}
          onCreated={(path) => void actions.move(path, `Přesunuto do ${path}`)}
          onClose={() => setNewFolderFor(null)}
        />
      )}
      {quickRule && <QuickRuleDialog request={quickRule} accounts={accounts} folders={folders} guard={guard} onClose={() => setQuickRule(null)} />}
      {compose && (
        <Compose
          initial={compose}
          replacesDraftId={editingDraft ?? undefined}
          accounts={accounts}
          onClose={() => setCompose(null)}
          guard={guard}
          onSent={(text) => {
            // the edited draft has been replaced: don't keep showing the old copy
            if (editingDraft && editingDraft === activeId) setActiveId(null);
            setCompose(null);
            notify(text);
          }}
        />
      )}
      {toast && (
        <div className={`toast ${toast.error ? 'error' : ''}`} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button
              className="link"
              onClick={async () => {
                const u = toast.undo!;
                setToast(null);
                await guard(api.undo(u), 'Vráceno zpět');
              }}
            >
              Zpět
            </button>
          )}
          <button className="icon" aria-label="Zavřít" onClick={() => setToast(null)}>
            ×
          </button>
        </div>
      )}
      <HoverUrl />
    </div>
  );
}

/** Red circle with a white number (32 px), for the taskbar button. */
function drawBadge(n: number): string {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e0362c';
  g.beginPath();
  g.arc(16, 16, 15, 0, Math.PI * 2);
  g.fill();
  const text = n > 99 ? '99+' : String(n);
  g.fillStyle = '#fff';
  g.font = `bold ${text.length > 2 ? 13 : text.length > 1 ? 17 : 20}px "Segoe UI", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 16, 17);
  return c.toDataURL('image/png');
}

/** Address of the link under the mouse, at the bottom left (like a browser's status bubble). */
function HoverUrl() {
  const [url, setUrl] = useState('');
  useEffect(() => onHoverUrl(setUrl), []);
  if (!url) return null;
  const mail = /^mailto:/i.test(url);
  let shown = url;
  try {
    shown = mail ? decodeURIComponent(url.slice(7).split('?')[0]!) : decodeURI(url);
  } catch {
    /* keep it as it is */
  }
  return (
    <div className="hover-url" aria-hidden>
      {mail ? `E-mail: ${shown}` : shown}
    </div>
  );
}
