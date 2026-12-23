import { useEffect, useRef, useState } from 'react';
import { Avatar } from './Avatar.js';
import { api } from './api.js';
import { TRASH_RETENTION, accountTint, accountHues } from './util.js';
import { setLayout, useLayout } from './layout.js';
import { PaperclipIcon, TruckIcon, UnsubscribeIcon } from './icons.js';
import type { AccountView, FolderView, MessageSummary } from './api.js';
import type { UnsubscribeStatus } from '../core/types.js';
import type { Mailbox } from './Sidebar.js';
import { FOLDER_LABEL, fmtDate, hue, initials, who } from './util.js';
import { Tag, tagStyle, visibleTags } from './Tag.js';
import { Receipts } from './Receipts.js';

export interface Filters {
  text: string;
  everywhere?: boolean;
  unread?: boolean;
  flagged?: boolean;
  attachments?: boolean;
}

interface BulkActions {
  move: (dest: string, label: string) => Promise<void>;
  flag: (change: { seen?: boolean; flagged?: boolean }, label?: string) => unknown;
  deleteForever: () => Promise<void>;
  trash: () => Promise<void>;
}

/** Switch between list beside the message (columns) and list above it (rows). */
function LayoutToggle() {
  const l = useLayout();
  const rows = l.orientation === 'rows';
  return (
    <button
      className="chip layout-toggle"
      onClick={() => setLayout({ orientation: rows ? 'columns' : 'rows' })}
      title={rows ? 'Zobrazit zprávu vedle seznamu' : 'Zobrazit zprávu pod seznamem'}
      aria-label={rows ? 'Rozložení: sloupce' : 'Rozložení: pod sebou'}
    >
      {rows ? '◫' : '⬒'}
    </button>
  );
}

/** Switch the list between full rows and compact ones. */
function DensityToggle() {
  const compact = useLayout().density === 'compact';
  return (
    <button
      className={`chip density-toggle ${compact ? 'on' : ''}`}
      onClick={() => setLayout({ density: compact ? 'comfortable' : 'compact' })}
      title={compact ? 'Kompaktní seznam (zapnuto, kliknutím vypnete)' : 'Kompaktní seznam: zpráva na jednom až dvou řádcích'}
      aria-label="Kompaktní seznam"
      aria-pressed={compact}
    >
      ☰
    </button>
  );
}

/** List orders offered in the sort menu: value = "<sort key>:<order>" for the search query. */
export const SORTS: [string, string][] = [
  ['date:newest', 'Nejnovější'],
  ['date:oldest', 'Nejstarší'],
  ['from:newest', 'Odesílatel A–Z'],
  ['from:oldest', 'Odesílatel Z–A'],
  ['subject:newest', 'Předmět A–Z'],
  ['subject:oldest', 'Předmět Z–A'],
  ['size:newest', 'Největší'],
  ['size:oldest', 'Nejmenší'],
];

/** Sort order of the list; remembered with the layout. */
function SortSelect() {
  const sort = useLayout().sort;
  const valid = SORTS.some(([v]) => v === sort) ? sort : 'date:newest';
  return (
    <select
      className={`chip sort-select ${valid !== 'date:newest' ? 'on' : ''}`}
      value={valid}
      onChange={(e) => setLayout({ sort: e.target.value })}
      title="Řazení zpráv"
      aria-label="Řazení zpráv"
    >
      {SORTS.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** Bar on top of the Trash: automatic emptying (per account) and "Vysypat koš". */
function TrashBar({ account, count, guard, onChanged }: { account?: AccountView; count: number; guard: <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>; onChanged: () => void }) {
  if (!account) return null;
  const days = account.settings.trashRetentionDays ?? 0;
  return (
    <div className="trash-bar">
      <label>
        Mazat automaticky{' '}
        <select
          value={days}
          onChange={async (e) => {
            const d = Number(e.target.value);
            const r = await guard(api.updateAccount(account.id, { settings: { trashRetentionDays: d } }), d ? `Koš se bude vyprazdňovat po ${d} dnech` : 'Automatické mazání koše vypnuto');
            if (r) {
              onChanged();
              if (d) void guard(api.purgeTrash(account.id));
            }
          }}
        >
          {TRASH_RETENTION.map(([d, label]) => (
            <option key={d} value={d}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button
        className="danger"
        disabled={!count}
        onClick={async () => {
          if (!confirm(`Trvale smazat všechny zprávy v koši (${count})? Tuto akci nelze vrátit.`)) return;
          const n = await guard(api.emptyTrash(account.id));
          if (n !== undefined) await guard(Promise.resolve(n), `Koš vysypán: ${n}`);
        }}
      >
        Vysypat koš
      </button>
    </div>
  );
}

/** What the row says about a newsletter already unsubscribed from. */
export function unsubscribedText(u: UnsubscribeStatus): { label: string; title: string } {
  const at = fmtDate(u.at, true);
  if (u.state === 'pending')
    return {
      label: 'Nedokončeno',
      title: u.method === 'mail' ? `Odhlášení ze dne ${at} čeká na odeslání e-mailu` : `Odhlášení ze dne ${at} čeká na dokončení na stránce odesílatele`,
    };
  if (u.state === 'still') return { label: 'Stále posílá', title: `Odhlášeno ${at}, ale další newsletter přišel ${fmtDate(u.lastAt ?? u.at, true)}` };
  return { label: 'Odhlášeno', title: `Odhlášeno ${at}` };
}

/**
 * "Odhlásit" on a newsletter's row, or what became of it once the user did; a click on it does not
 * open the message.
 */
function UnsubButton({ m, onUnsubscribe, onStatus }: { m: MessageSummary; onUnsubscribe: (m: MessageSummary) => void; onStatus: (e: React.MouseEvent, m: MessageSummary) => void }) {
  if (m.unsubscribed) {
    const t = unsubscribedText(m.unsubscribed);
    return (
      <button
        className={`row-unsub is-${m.unsubscribed.state}`}
        onClick={(e) => (e.stopPropagation(), onStatus(e, m))}
        onDoubleClick={(e) => e.stopPropagation()}
        title={`${t.title}. Kliknutím zobrazíte možnosti.`}
      >
        {t.label}
      </button>
    );
  }
  return (
    <button
      className="row-unsub"
      onClick={(e) => (e.stopPropagation(), onUnsubscribe(m))}
      onDoubleClick={(e) => e.stopPropagation()}
      title="Odhlásit odběr tohoto newsletteru"
    >
      <UnsubscribeIcon /> Odhlásit
    </button>
  );
}

/** "Sledovat" on a shipping e-mail's row: opens the carrier's tracking page; a click does not open the message. */
export function TrackButton({ m, className = 'row-track' }: { m: Pick<MessageSummary, 'tracking'>; className?: string }) {
  const t = m.tracking;
  if (!t) return null;
  return (
    <button
      className={className}
      onClick={(e) => (e.stopPropagation(), void api.openExternal(t.url))}
      onDoubleClick={(e) => e.stopPropagation()}
      title={`Sledovat zásilku${t.carrier ? ` (${t.carrier}${t.number ? ` ${t.number}` : ''})` : ''} v prohlížeči`}
    >
      <TruckIcon /> Sledovat
    </button>
  );
}

export function MessageList(p: {
  list: { total: number; messages: MessageSummary[] };
  accounts: AccountView[];
  folders: Record<string, FolderView[]>;
  mailbox: Mailbox;
  filters: Filters;
  onFilters: (f: Filters) => void;
  selected: number[];
  activeId: number | null;
  onSelect: (ids: number[]) => void;
  onOpen: (id: number) => void;
  onMore: () => void;
  onBulk: BulkActions;
  onTag: (tag: string) => void;
  onContextMenu: (e: React.MouseEvent, m: MessageSummary) => void;
  onUnsubscribe: (m: MessageSummary) => void;
  onUnsubscribeStatus: (e: React.MouseEvent, m: MessageSummary) => void;
  guard: <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;
  onAccountsChanged: () => void;
  onCloseTag: () => void;
  onClearFilters: () => void;
}) {
  const [text, setText] = useState(p.filters.text);
  const lastClicked = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => text !== p.filters.text && p.onFilters({ ...p.filters, text }), 250);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  // Filters cleared from outside (button, Esc): empty the search box too.
  useEffect(() => {
    if (p.filters.text !== text) setText(p.filters.text);
  }, [p.filters.text]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtersOn = !!(p.filters.text || p.filters.unread || p.filters.flagged || p.filters.attachments);

  useEffect(() => {
    listRef.current?.querySelector('.row.active')?.scrollIntoView({ block: 'nearest' });
  }, [p.activeId]);

  const folder = p.mailbox.accountId
    ? p.folders[p.mailbox.accountId]?.find((f) => f.path === p.mailbox.folder || f.specialUse === p.mailbox.folder)
    : undefined;
  const title = folder
    ? `${FOLDER_LABEL[folder.specialUse ?? ''] ?? folder.name}`
    : `${FOLDER_LABEL[p.mailbox.folder] ?? p.mailbox.folder}${p.accounts.length > 1 ? ' – všechny účty' : ''}`;
  const hues = accountHues(p.accounts);
  const accName = (id: string) => p.accounts.find((a) => a.id === id)?.name ?? id;
  const multi = p.accounts.length > 1 && !p.mailbox.accountId;
  const compact = useLayout().density === 'compact';
  const folderName = (m: MessageSummary) => FOLDER_LABEL[m.folderSpecialUse ?? ''] ?? m.folder;

  const click = (e: React.MouseEvent, id: number) => {
    if (e.ctrlKey || e.metaKey) {
      p.onSelect(p.selected.includes(id) ? p.selected.filter((x) => x !== id) : [...p.selected, id]);
    } else if (e.shiftKey && lastClicked.current !== null) {
      const ids = p.list.messages.map((m) => m.id);
      const [a, b] = [ids.indexOf(lastClicked.current), ids.indexOf(id)].sort((x, y) => x - y);
      p.onSelect(ids.slice(a, b! + 1));
    } else {
      p.onOpen(id);
    }
    lastClicked.current = id;
  };

  const chip = (key: 'unread' | 'flagged' | 'attachments', label: React.ReactNode, hint: string) => (
    <button
      className={`chip ${p.filters[key] ? 'on' : ''}`}
      onClick={() => p.onFilters({ ...p.filters, [key]: !p.filters[key] })}
      title={`${hint}${p.filters[key] ? ' (zapnuto, kliknutím vypnete)' : ''}`}
      aria-label={hint}
      aria-pressed={!!p.filters[key]}
    >
      {label}
    </button>
  );

  return (
    <section className="list">
      <header className="list-head">
        <div className="search-wrap">
          <input id="search" type="search" placeholder="Hledat (/)…" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="chips">
          <LayoutToggle />
          <DensityToggle />
          {chip('unread', 'Nepřečtené', 'Zobrazit jen nepřečtené zprávy')}
          {chip('flagged', '★', 'Zobrazit jen zprávy s hvězdičkou')}
          {chip('attachments', <PaperclipIcon />, 'Zobrazit jen zprávy s přílohou')}
          <SortSelect />
          {p.filters.text && (
            <button className={`chip ${p.filters.everywhere ? 'on' : ''}`} onClick={() => p.onFilters({ ...p.filters, everywhere: !p.filters.everywhere })} title="Hledat ve všech složkách, ne jen v této">
              Všude
            </button>
          )}
          {filtersOn && (
            <button className="chip clear" onClick={p.onClearFilters} title="Zrušit všechny filtry a hledání (Esc)">
              × Zrušit filtry
            </button>
          )}
        </div>
        {/* The selection bar takes the title's place, so the list does not jump down. */}
        {p.selected.length > 1 ? (
          <div className="bulkbar">
            <span>
              Vybráno {p.selected.length}
              {p.selected.length === p.list.messages.length && p.list.total > p.list.messages.length && (
                <span className="muted"> (načtené; celkem {p.list.total})</span>
              )}
            </span>
            <button onClick={() => p.onBulk.flag({ seen: true }, 'Označeno jako přečtené')}>Přečteno</button>
            <button onClick={() => p.onBulk.move('archive', 'Archivováno')}>Archivovat</button>
            {p.selected.every((id) => p.list.messages.find((m) => m.id === id)?.folderSpecialUse === 'trash') ? (
              <button className="danger" onClick={() => p.onBulk.trash()}>
                Smazat trvale
              </button>
              ) : (
              <button onClick={() => p.onBulk.trash()}>Koš</button>
            )}
            <button className="link" onClick={() => p.onSelect([])}>
              Zrušit
            </button>
          </div>
        ) : (
          <div className="list-title">
            {p.mailbox.tag ? (
              <strong className="list-tag-title">
                <span className="tag-dot" style={tagStyle(p.mailbox.tag)} aria-hidden />
                {p.mailbox.tag}
                <button className="icon close-tag" onClick={p.onCloseTag} title="Zrušit filtr štítku a vrátit se do složky (Esc)" aria-label="Zrušit filtr štítku">
                  ×
                </button>
              </strong>
              ) : (
              <strong>{p.filters.text && p.filters.everywhere ? 'Výsledky hledání' : title}</strong>
            )}
            <span className="muted">{p.list.total}</span>
          </div>
        )}
      </header>

      {folder?.specialUse === 'trash' && p.mailbox.accountId && (
        <TrashBar
          account={p.accounts.find((a) => a.id === p.mailbox.accountId)}
          count={p.list.total}
          guard={p.guard}
          onChanged={p.onAccountsChanged}
        />
      )}

      <div className="rows" ref={listRef}>
        {p.list.messages.map((m) => {
          const name = who(m.from) || '(bez odesílatele)';
          const isSent = m.folderSpecialUse === 'sent' || m.folderSpecialUse === 'drafts';
          const shown = isSent ? `Komu: ${m.to.map((a) => a.name || a.address).join(', ')}` : name;
          const tags = visibleTags(m.flags.keywords);
          return (
            <div
              key={m.id}
              data-id={m.id}
              className={`row ${compact ? 'compact' : ''} ${hues.has(m.accountId) ? 'acc-tint' : ''} ${m.flags.seen ? '' : 'unread'} ${p.activeId === m.id ? 'active' : ''} ${p.selected.includes(m.id) ? 'selected' : ''}`}
              style={accountTint(hues, m.accountId)}
              onClick={(e) => click(e, m.id)}
              onDoubleClick={() => void api.openMessageWindow(m.id)}
              onContextMenu={(e) => p.onContextMenu(e, m)}
              role="button"
              tabIndex={-1}
            >
              <Avatar address={m.from?.address} name={name} />
              {compact ? (
                <div className="row-c" title={multi ? accName(m.accountId) : p.mailbox.tag ? folderName(m) : undefined}>
                  <span className="row-from">{shown}</span>
                  <span className="row-subject">
                    {m.flags.flagged && <span className="star">★</span>}
                    {m.flags.answered && <span className="muted" title="Odpovězeno">↩ </span>}
                    {m.subject || '(bez předmětu)'}
                    {m.snippet && <span className="row-snip"> – {m.snippet}</span>}
                  </span>
                  <span className="row-marks">
                    <Receipts receipts={m.receipts} />
                    {tags.map((k) => (
                      <span key={k} className="tag-dot" style={tagStyle(k)} title={k} />
                    ))}
                    {m.hasAttachments && (
                      <span className="muted" title="Zpráva má přílohu">
                        <PaperclipIcon />
                      </span>
                    )}
                  </span>
                  <span className="row-date">
                    <TrackButton m={m} />
                    {m.unsubscribe && <UnsubButton m={m} onUnsubscribe={p.onUnsubscribe} onStatus={p.onUnsubscribeStatus} />}
                    {fmtDate(m.date)}
                  </span>
                </div>
              ) : (
                <div className="row-main">
                  <div className="row-top">
                    <span className="row-from">{shown}</span>
                    <TrackButton m={m} />
                    {m.unsubscribe && <UnsubButton m={m} onUnsubscribe={p.onUnsubscribe} onStatus={p.onUnsubscribeStatus} />}
                    <span className="row-date">{fmtDate(m.date)}</span>
                  </div>
                  <div className="row-subject">
                    {m.flags.flagged && <span className="star">★</span>}
                    {m.flags.answered && <span className="muted" title="Odpovězeno">↩ </span>}
                    {m.subject || '(bez předmětu)'}
                    {m.hasAttachments && (
                      <span className="muted" title="Zpráva má přílohu">
                        {' '}
                        <PaperclipIcon />
                      </span>
                    )}
                    <Receipts receipts={m.receipts} />
                  </div>
                  <div className="row-snippet">{m.snippet}</div>
                  {(multi || p.mailbox.tag || tags.length > 0) && (
                    <div className="row-tags">
                      {multi && <span className="tag acc">{accName(m.accountId)}</span>}
                      {p.mailbox.tag && <span className="tag">{folderName(m)}</span>}
                      {tags.map((k) => (
                        <Tag key={k} name={k} onOpen={k === p.mailbox.tag ? undefined : p.onTag} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {!p.list.messages.length && <div className="empty">Žádné zprávy</div>}
        {p.list.messages.length < p.list.total && (
          <button className="more" onClick={p.onMore}>
            Načíst další ({p.list.total - p.list.messages.length})
          </button>
        )}
      </div>
    </section>
  );
}
