import type { AccountView, FolderView } from './api.js';
import type { View } from './App.js';
import { FOLDER_ICON, FOLDER_LABEL, accountTint, accountHues } from './util.js';
import { useEffect, useState } from 'react';
import { isDark, onThemeChange, setTheme } from './theme.js';
import { tagStyle } from './Tag.js';

/** One-click light/dark switch; "system" stays available in Settings. */
function ThemeToggle() {
  const [dark, setDark] = useState(isDark());
  useEffect(() => onThemeChange(() => setDark(isDark())), []);
  return (
    <button className="icon" onClick={() => setTheme(dark ? 'light' : 'dark')} title={dark ? 'Světlý režim' : 'Tmavý režim'} aria-label={dark ? 'Přepnout na světlý režim' : 'Přepnout na tmavý režim'}>
      {dark ? '☀' : '☾'}
    </button>
  );
}

export interface Mailbox {
  accountId?: string;
  /** folder path or special-use name; ignored when `tag` is set */
  folder: string;
  /** show mail with this tag from every folder and account */
  tag?: string;
}

export interface TagInfo {
  name: string;
  count: number;
  unread: number;
}

const ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];

const COLLAPSED_KEY = 'sidebar.collapsed';

/** Which sidebar sections (account ids, "all", "tags") are collapsed; remembered across restarts. */
function useCollapsed(): [Set<string>, (key: string) => void] {
  const [set, setSet] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (key: string) =>
    setSet((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });
  return [set, toggle];
}

/** Section heading that folds the section away; when folded it can show a summary badge. */
function SectionHead(p: { id: string; collapsed: boolean; onToggle: (id: string) => void; title?: string; active?: boolean; badge?: number; children: React.ReactNode }) {
  return (
    <h3 className={`section-head ${p.active ? 'active-within' : ''}`} title={p.title}>
      <button
        className="section-toggle"
        onClick={() => p.onToggle(p.id)}
        aria-expanded={!p.collapsed}
        title={p.collapsed ? 'Rozbalit' : 'Sbalit'}
      >
        <span className="chevron" aria-hidden>
          {p.collapsed ? '▸' : '▾'}
        </span>
        {p.children}
        {p.collapsed && !!p.badge && <span className="badge">{p.badge}</span>}
      </button>
    </h3>
  );
}

export function Sidebar(p: {
  accounts: AccountView[];
  folders: Record<string, FolderView[]>;
  tags: TagInfo[];
  mailbox: Mailbox;
  view: View;
  pendingApprovals: number;
  /** Reminders that are due now. */
  dueNotes: number;
  syncing: boolean;
  onMailbox: (m: Mailbox) => void;
  onView: (v: View) => void;
  onCompose: () => void;
  onSync: () => void;
  chatOpen: boolean;
  onToggleChat: () => void;
  version?: string;
  updateAvailable?: string | null;
  onAbout: () => void;
  /** Where the open message lives: its account and folder get outlined in the account's color. */
  openAt?: { accountId: string; folder: string };
  /** Right-click on a folder of an account. */
  onFolderMenu?: (e: React.MouseEvent, accountId: string, folder: FolderView) => void;
}) {
  const isMail = p.view.kind === 'mail' && !p.mailbox.tag;
  const hues = accountHues(p.accounts);
  const [collapsed, toggle] = useCollapsed();
  const unifiedUnread = (use: string) =>
    Object.values(p.folders)
      .flat()
      .filter((f) => f.specialUse === use)
      .reduce((s, f) => s + f.unread, 0);

  const item = (label: string, icon: string, active: boolean, onClick: () => void, badge?: number, title?: string, onMenu?: (e: React.MouseEvent) => void, holds?: boolean) => (
    <button className={`nav-item ${active ? 'active' : ''} ${holds ? 'holds-open' : ''}`} onClick={onClick} onContextMenu={onMenu} title={title ?? label}>
      <span className="nav-icon" aria-hidden>
        {icon}
      </span>
      <span className="nav-label">{label}</span>
      {!!badge && <span className="badge">{badge}</span>}
    </button>
  );

  return (
    <nav className="sidebar">
      <div className="sidebar-top">
        <button className="primary compose-btn" onClick={p.onCompose} title="Nová zpráva (c)">
          ✎ Napsat
        </button>
        <button className={`icon ${p.syncing ? 'spin' : ''}`} onClick={p.onSync} title="Synchronizovat">
          ⟳
        </button>
        <ThemeToggle />
      </div>

      <div className="nav-scroll">
        {p.accounts.length > 1 && (
          <section>
            <SectionHead id="all" collapsed={collapsed.has('all')} onToggle={toggle} badge={unifiedUnread('inbox')} active={isMail && !p.mailbox.accountId}>
              <span className="acc-name">Všechny účty</span>
            </SectionHead>
            {/* Across accounts only the inbox; the other folders are under each account. */}
            {!collapsed.has('all') &&
              item(
                FOLDER_LABEL['inbox']!,
                FOLDER_ICON['inbox']!,
                isMail && !p.mailbox.accountId && p.mailbox.folder === 'inbox',
                () => p.onMailbox({ folder: 'inbox' }),
                unifiedUnread('inbox'),
              )}
          </section>
        )}

        {p.accounts.map((a) => {
          const tint = accountTint(hues, a.id);
          const fs = p.folders[a.id] ?? [];
          const special = ORDER.map((u) => fs.find((f) => f.specialUse === u)).filter((f): f is FolderView => !!f);
          // Everything not shown as a special folder above, including a second candidate for the same role.
          const other = fs.filter((f) => !special.includes(f));
          const folded = collapsed.has(a.id);
          return (
            <section key={a.id} className={`${tint ? 'acc-section acc-tint' : ''} ${p.openAt?.accountId === a.id ? 'holds-open' : ''}`} style={tint}>
              <SectionHead
                id={a.id}
                collapsed={folded}
                onToggle={toggle}
                title={a.email}
                badge={fs.find((f) => f.specialUse === 'inbox')?.unread}
                active={isMail && p.mailbox.accountId === a.id}
              >
                <span className="acc-name">{a.name}</span>
                <span className={`ai-chip level-${a.aiPolicy.level}`} title={`Oprávnění AI: ${a.aiPolicy.level}`}>
                  AI
                </span>
              </SectionHead>
              {!folded && special.map((f) =>
                item(
                  FOLDER_LABEL[f.specialUse!] ?? f.name,
                  FOLDER_ICON[f.specialUse!] ?? '▸',
                  isMail && p.mailbox.accountId === a.id && (p.mailbox.folder === f.path || p.mailbox.folder === f.specialUse),
                  () => p.onMailbox({ accountId: a.id, folder: f.path }),
                  f.specialUse === 'inbox' || f.specialUse === 'junk' ? f.unread : f.specialUse === 'drafts' ? f.total : undefined,
                  undefined,
                  p.onFolderMenu && ((e) => p.onFolderMenu!(e, a.id, f)),
                  p.openAt?.accountId === a.id && p.openAt.folder === f.path,
                ),
              )}
              {!folded && other.map((f) => (
                <div key={f.path} style={{ paddingLeft: `${Math.max(0, f.path.split(f.delimiter).length - 1) * 12}px` }}>
                  {item(f.name, '▸', isMail && p.mailbox.accountId === a.id && p.mailbox.folder === f.path, () => p.onMailbox({ accountId: a.id, folder: f.path }), f.unread, f.path, p.onFolderMenu && ((e) => p.onFolderMenu!(e, a.id, f)), p.openAt?.accountId === a.id && p.openAt.folder === f.path)}
                </div>
              ))}
            </section>
          );
        })}

        {p.tags.length > 0 && (
          <section className="tag-nav">
            <SectionHead id="tags" collapsed={collapsed.has('tags')} onToggle={toggle} active={p.view.kind === 'mail' && !!p.mailbox.tag}>
              <span className="acc-name">Štítky</span>
            </SectionHead>
            {!collapsed.has('tags') && p.tags.map((t) => (
              <button
                key={t.name}
                className={`nav-item ${p.view.kind === 'mail' && p.mailbox.tag === t.name ? 'active' : ''}`}
                onClick={() => p.onMailbox({ folder: '', tag: t.name })}
                title={`${t.name}: ${t.count} zpráv`}
              >
                <span className="nav-icon" aria-hidden>
                  <span className="tag-dot" style={tagStyle(t.name)} />
                </span>
                <span className="nav-label">{t.name}</span>
                {t.unread > 0 && <span className="badge">{t.unread}</span>}
              </button>
            ))}
          </section>
        )}
      </div>

      <div className="sidebar-bottom">
        {item('Chat s AI', '✦', p.chatOpen, p.onToggleChat, undefined, p.chatOpen ? 'Zavřít chat s AI' : 'Otevřít chat s AI o vaší poště')}
        {item('Ke schválení', '✋', p.view.kind === 'approvals', () => p.onView({ kind: 'approvals' }), p.pendingApprovals, 'E-maily a změny pravidel, které chce AI provést')}
        {item('Poznámky a úkoly', '☑', p.view.kind === 'notes', () => p.onView({ kind: 'notes' }), p.dueNotes, 'Poznámky k vláknům, úkoly a připomínky')}
        {item('Pokyny a pravidla', '📋', p.view.kind === 'playbook', () => p.onView({ kind: 'playbook' }), undefined, 'Pokyny pro AI a automatická pravidla pošty')}
        {item('Aktivita AI', '◎', p.view.kind === 'activity', () => p.onView({ kind: 'activity' }))}
        {item('Nastavení', '⚙', p.view.kind === 'settings', () => p.onView({ kind: 'settings' }))}
        {p.version && (
          <button className="version-link" onClick={p.onAbout} title="O aplikaci">
            MCP Mail Client {p.version}
            {p.updateAvailable && <span className="pill update">nová {p.updateAvailable}</span>}
          </button>
        )}
      </div>
    </nav>
  );
}
