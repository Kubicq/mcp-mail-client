import { useEffect, useMemo, useState } from 'react';
import { Avatar, SenderAvatar } from './Avatar.js';
import { darkenHtml } from './darkmail.js';
import { useIsDark } from './theme.js';
import { ArchiveIcon, EditIcon, ForwardIcon, NewWindowIcon, PaperclipIcon, ReplyAllIcon, ReplyIcon, SpamIcon, StarIcon, TagIcon, TrashIcon, UnreadIcon } from './icons.js';
import { domainOf, type QuickRuleRequest } from './QuickRule.js';
import { folderLabels, accountTint, accountHues } from './util.js';
import { FolderSelect } from './FolderSelect.js';
import { api, onChange, type AccountView, type FolderView, type MessageSummary, type MessageView } from './api.js';
import { FOLDER_LABEL, PRIORITY_LABEL, fmtDate, fmtSize, full, hue, initials, who } from './util.js';
import { Tag, visibleTags } from './Tag.js';
import { Receipts } from './Receipts.js';
import { SourceView } from './SourceView.js';
import { TrackButton } from './MessageList.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

interface Actions {
  move: (dest: string, label: string) => Promise<void>;
  flag: (change: { seen?: boolean; flagged?: boolean }, label?: string) => unknown;
  deleteForever: () => Promise<void>;
  trash: () => Promise<void>;
  reply: (all: boolean) => unknown;
  forward: () => unknown;
  editDraft: () => unknown;
  editTags: () => unknown;
}

/** One attachment: open on click, save with the arrow. */
function AttachmentChip({ a, guard }: { a: MessageView['attachments'][number]; guard: Guard }) {
  return (
    <div className="att">
      <button className="att-open" onClick={() => guard(api.openAttachment(a.id))} title="Otevřít">
        <PaperclipIcon /> <span className="att-name">{a.filename}</span> <span className="muted">{fmtSize(a.size)}</span>
      </button>
      <button className="icon" onClick={() => guard(api.saveAttachment(a.id), 'Uloženo')} title="Uložit jako…">
        ⤓
      </button>
    </div>
  );
}

/**
 * Attachments of a message. One file: shown as it is. More: a single line with how many there are,
 * their total size and "Uložit vše"; "Zobrazit" unfolds the list, each file can be opened or saved.
 */
function Attachments({ files, guard }: { files: MessageView['attachments']; guard: Guard }) {
  const [open, setOpen] = useState(false);
  if (!files.length) return null;
  if (files.length === 1) {
    return (
      <div className="attachments">
        <AttachmentChip a={files[0]!} guard={guard} />
      </div>
    );
  }
  const total = files.reduce((s, a) => s + a.size, 0);
  const n = files.length;
  const saveAll = async () => {
    const r = await guard(api.saveAttachments(files.map((a) => a.id)));
    if (r) {
      void guard(Promise.resolve(r), `Uloženo ${r.count} ${r.count < 5 ? 'soubory' : 'souborů'} do ${r.dir}`);
      void api.showInFolder(r.dir);
    }
  };
  return (
    <div className={`att-group ${open ? 'open' : ''}`}>
      <div className="att-summary">
        <button className="att-toggle" onClick={() => setOpen(!open)} title={open ? 'Skrýt přílohy' : 'Zobrazit všechny přílohy'}>
          <span className="chevron" aria-hidden>
            {open ? '▾' : '▸'}
          </span>
          <PaperclipIcon /> <strong>{n} {n < 5 ? 'přílohy' : 'příloh'}</strong> <span className="muted">· {fmtSize(total)}</span>        </button>
        <button onClick={() => void saveAll()} title="Uložit všechny přílohy do vybrané složky">
          ⤓ Uložit vše…
        </button>
      </div>
      {open && (
        <div className="attachments list">
          {files.map((a) => (
            <AttachmentChip key={a.id} a={a} guard={guard} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Transparent 1×1 picture standing in for an embedded one until it arrives. */
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

/**
 * Remote images: blocked by default. "Zobrazit" shows them now; "Vždy u této zprávy" and "Vždy od
 * odesílatele" remember it (also on the user's other computers). A remembered permission can be
 * withdrawn here.
 */
function RemoteImagesNote(p: { m: MessageView; shown: boolean; onShow: (on: boolean) => void; onChanged: (r: MessageView['remoteImages']) => void; guard: Guard }) {
  const { m } = p;
  const sender = m.from?.address;
  const set = async (scope: 'message' | 'sender', allowed: boolean, ok: string) => {
    const r = await p.guard(api.setRemoteImages(m.id, scope, allowed), ok);
    if (!r) return;
    p.onChanged(r);
    p.onShow(r.message || r.sender);
  };
  if (!p.shown) {
    return (
      <span className="remote-note">
        Vzdálené obrázky jsou blokované.
        <button className="link" onClick={() => p.onShow(true)} title="Zobrazit jen teď">
          Zobrazit
        </button>
        <button className="link" onClick={() => void set('message', true, 'U této zprávy se obrázky budou zobrazovat vždy')}>
          Vždy u této zprávy
        </button>
        {sender && (
          <button className="link" onClick={() => void set('sender', true, `Obrázky od ${sender} se budou zobrazovat vždy`)} title={`Všechny zprávy od ${sender}`}>
            Vždy od odesílatele
          </button>
        )}
      </span>
    );
  }
  if (m.remoteImages.sender) {
    return (
      <span className="remote-note">
        Obrázky od {sender} se zobrazují vždy.
        <button className="link" onClick={() => void set('sender', false, `Obrázky od ${sender} budou zase blokované`)}>
          Zrušit
        </button>
      </span>
    );
  }
  if (m.remoteImages.message) {
    return (
      <span className="remote-note">
        U této zprávy se obrázky zobrazují vždy.
        <button className="link" onClick={() => void set('message', false, 'Obrázky u této zprávy budou zase blokované')}>
          Zrušit
        </button>
        {sender && (
          <button className="link" onClick={() => void set('sender', true, `Obrázky od ${sender} se budou zobrazovat vždy`)}>
            Vždy od odesílatele
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="remote-note">
      Obrázky jsou zobrazené jen teď.
      <button className="link" onClick={() => void set('message', true, 'U této zprávy se obrázky budou zobrazovat vždy')}>
        Zapamatovat u zprávy
      </button>
      {sender && (
        <button className="link" onClick={() => void set('sender', true, `Obrázky od ${sender} se budou zobrazovat vždy`)}>
          Vždy od odesílatele
        </button>
      )}
    </span>
  );
}

/**
 * Email HTML in a sandboxed iframe: no scripts, no same-origin, remote content blocked by CSP until the
 * user allows it, links open in the system browser (window open handler in main).
 */
export function HtmlBody({ html, allowRemote, darkMail, compact }: { html: string; allowRemote: boolean; darkMail?: boolean; compact?: boolean }) {
  const appDark = useIsDark();
  /** The e-mail itself redrawn in dark colors (see darkmail.ts); otherwise only dimmed a little. */
  const dark = appDark && !!darkMail;
  const srcdoc = useMemo(() => {
    const csp = `default-src 'none'; style-src 'unsafe-inline'${allowRemote ? ' https: http:' : ''}; img-src data:${allowRemote ? ' https: http:' : ''}; font-src data:${allowRemote ? ' https:' : ''}`;
    const base = dark ? 'color:#dfe2e7;background:#1d2026;color-scheme:dark' : 'color:#1d2027;background:#fff';
    const extra = dark ? 'a{color:#8ab4ff}blockquote{border-left-color:#3a404b!important}hr{border-color:#3a404b}' : '';
    let body = html;
    if (dark) {
      try {
        body = darkenHtml(html);
      } catch {
        /* keep the original */
      }
    }
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">
<style>html,body{margin:0;padding:0;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;${base};overflow-wrap:anywhere}
body{padding:4px 2px}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .5em;padding-left:.8em;border-left:3px solid #ccd}${extra}</style>
</head><body>${body}</body></html>`;
  }, [html, allowRemote, dark]);

  // Sandboxed without allow-same-origin, so its content height cannot be read: the frame gets a fixed
  // viewport-based height (CSS .mail-frame) and scrolls on its own.
  return (
    <iframe
      className={`mail-frame ${compact ? 'compact' : ''} ${dark ? 'dark' : appDark ? 'dim' : ''}`}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcdoc}
      title="Obsah zprávy"
    />
  );
}

/** Plain text with clickable links and dimmed quotes. */
function TextBody({ text }: { text: string }) {
  const parts = text.split('\n').map((line, i) => {
    const quoted = /^\s*>/.test(line);
    const segs = line.split(/(https?:\/\/[^\s<>"]+)/g).map((s, j) =>
      /^https?:\/\//.test(s) ? (
        <a key={j} href={s} onClick={(e) => (e.preventDefault(), void api.openExternal(s))}>
          {s}
        </a>
      ) : (
        s
      ),
    );
    return (
      <div key={i} className={quoted ? 'quote' : undefined}>
        {segs.length ? segs : ' '}
      </div>
    );
  });
  return <div className="text-body">{parts}</div>;
}

/** ISO time → value of an <input type="datetime-local"> in local time. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function AnnotationCard({ m, guard, onSaved }: { m: MessageView; guard: Guard; onSaved: () => void }) {
  const a = m.annotations.thread ?? m.annotations.message;
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ summary: a?.summary ?? '', priority: a?.priority ?? '', todo: a?.todo ?? '', notes: a?.notes ?? '', remindAt: a?.remindAt ? toLocalInput(a.remindAt) : '' });
  if (!a && !edit)
    return (
      <button className="link add-note" onClick={() => setEdit(true)}>
        + Poznámka k vláknu
      </button>
    );
  if (!edit && a)
    return (
      <div className={`note-card prio-${a.priority ?? 'none'}`}>
        <div className="note-head">
          <span>
            {a.updatedBy && a.updatedBy !== 'desktop' ? `Poznámka AI (${a.updatedBy})` : 'Poznámka'}
            {a.priority && <span className="pill">{PRIORITY_LABEL[a.priority]}</span>}
            {a.remindAt && <span className="pill">⏰ {fmtDate(a.remindAt, true)}</span>}
          </span>
          <button className="link" onClick={() => setEdit(true)}>
            Upravit
          </button>
        </div>
        {a.summary && <p>{a.summary}</p>}
        {a.todo && (
          <label className={`check todo-check ${a.todoDoneAt ? 'done' : ''}`}>
            <input
              type="checkbox"
              checked={!!a.todoDoneAt}
              onChange={async (e) => {
                await guard(api.annotate(m.id, 'thread', { todoDoneAt: e.target.checked ? new Date().toISOString() : null }), e.target.checked ? 'Úkol hotový' : undefined);
                onSaved();
              }}
            />
            {a.todo}
          </label>
        )}
        {a.notes && <p className="muted">{a.notes}</p>}
        {a.labels.length > 0 && <p>{a.labels.map((l) => <span key={l} className="tag">{l}</span>)}</p>}
      </div>
    );
  const save = async () => {
    await guard(
      api.annotate(m.id, 'thread', {
        summary: form.summary || null,
        priority: (form.priority || null) as never,
        todo: form.todo || null,
        notes: form.notes || null,
        remindAt: form.remindAt ? new Date(form.remindAt).toISOString() : null,
      }),
    );
    setEdit(false);
    onSaved();
  };
  return (
    <div className="note-card editing">
      <input placeholder="Shrnutí" value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
      <div className="row2">
        <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
          <option value="">Priorita –</option>
          {Object.entries(PRIORITY_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input type="datetime-local" value={form.remindAt} onChange={(e) => setForm({ ...form, remindAt: e.target.value })} title="Připomenout" />
      </div>
      <input placeholder="Úkol" value={form.todo} onChange={(e) => setForm({ ...form, todo: e.target.value })} />
      <textarea placeholder="Poznámky" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      <div className="row2 end">
        <button className="link" onClick={() => setEdit(false)}>
          Zrušit
        </button>
        <button className="primary" onClick={save}>
          Uložit
        </button>
      </div>
    </div>
  );
}

export function Reader(p: {
  messageId: number | null;
  selectedCount: number;
  accounts: AccountView[];
  folders: Record<string, FolderView[]>;
  actions: Actions;
  guard: Guard;
  onTag: (tag: string) => void;
  onQuickRule: (r: QuickRuleRequest) => void;
  /** Show another message (from the thread) as the main one. */
  onOpenMessage: (id: number) => void;
  /** This is a window of its own showing just this message. */
  standalone?: boolean;
}) {
  const [m, setM] = useState<MessageView | null>(null);
  const [thread, setThread] = useState<MessageSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [allowRemote, setAllowRemote] = useState(false);
  const appDark = useIsDark();
  const [darkMail, setDarkMailState] = useState(() => localStorage.getItem('darkMail') !== 'off');
  const setDarkMail = (on: boolean) => {
    localStorage.setItem('darkMail', on ? 'on' : 'off');
    setDarkMailState(on);
  };
  /** null = follow the account's message format setting */
  const [showHtml, setShowHtml] = useState<boolean | null>(null);
  /** The raw message instead of its text (per message: back to the text on the next one). */
  const [source, setSource] = useState(false);
  useEffect(() => setSource(false), [p.messageId]);
  const [rev, setRev] = useState(0);
  // Flags changed elsewhere (tags from the menu or dialog, another computer): update them in place, the body stays.
  useEffect(
    () =>
      onChange((c) => {
        if (c.kind !== 'message.updated' || Number(c.entityId) !== p.messageId || !c.data['flags']) return;
        const flags = c.data['flags'] as MessageView['flags'];
        setM((cur) => (cur && cur.id === p.messageId ? { ...cur, flags } : cur));
      }),
    [p.messageId],
  );

  useEffect(() => {
    if (!p.messageId) return;
    let alive = true;
    setError(null);
    api
      .message(p.messageId)
      .then(async (msg) => {
        if (!alive) return;
        const inline = !!msg.html && /\bcid:/i.test(msg.html);
        // Pictures embedded in the message come from the server: show the message now (empty
        // placeholders), fill them in when they arrive.
        setM(inline ? { ...msg, html: msg.html!.replace(/(["'(])cid:[^"'\s)>]+/gi, '$1' + BLANK) } : msg);
        if (p.standalone) document.title = `${msg.subject || '(bez předmětu)'} – MCP Mail Client`;
        if (inline) {
          void api
            .messageInlineHtml(msg.id)
            .then((html) => alive && setM((cur) => (cur && cur.id === msg.id ? { ...cur, html } : cur)))
            .catch(() => undefined);
        }
        setAllowRemote(msg.remoteImages.message || msg.remoteImages.sender);
        setThread(await api.thread(msg.id));
        if (!msg.flags.seen) void api.setFlags([msg.id], { seen: true });
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [p.messageId, rev]);

  if (p.selectedCount > 1) return <section className="reader empty">Vybráno {p.selectedCount} zpráv</section>;
  if (!p.messageId) return <section className="reader empty">Vyberte zprávu</section>;
  if (error) return <section className="reader empty error">{error}</section>;
  if (!m) return <section className="reader empty">Načítám…</section>;

  const folders = p.folders[m.accountId] ?? [];
  const account = p.accounts.find((a) => a.id === m.accountId);
  const htmlOn = showHtml ?? account?.settings.messageFormat !== 'text';
  const hasRemote = !!m.html && /<img[^>]+src=["']?https?:/i.test(m.html);
  const others = thread.filter((t) => t.id !== m.id);
  const hasNote = !!(m.annotations.thread ?? m.annotations.message);
  const foreignSender = !!m.from && !p.accounts.some((a) => a.email === m.from!.address.toLowerCase());

  return (
    <section className={`reader ${accountHues(p.accounts).has(m.accountId) ? 'acc-tint' : ''}`} style={accountTint(accountHues(p.accounts), m.accountId)}>
      <div className="toolbar">
        {m.folderSpecialUse === 'drafts' ? (
          <button className="primary tb-text" onClick={() => p.actions.editDraft()} title="Otevřít koncept k úpravě a odeslání (Enter)">
            <EditIcon /> Upravit
          </button>
        ) : (
          <>
            <button className="tb-text" onClick={() => p.actions.reply(false)} title="Odpovědět (r)">
              <ReplyIcon /> Odpovědět
            </button>
            <button className="tb-icon" onClick={() => p.actions.reply(true)} title="Odpovědět všem (a)" aria-label="Odpovědět všem">
              <ReplyAllIcon />
            </button>
          </>
        )}
        <button className="tb-icon" onClick={() => p.actions.forward()} title="Přeposlat (f)" aria-label="Přeposlat">
          <ForwardIcon />
        </button>
        <span className="sep" />
        <button className="tb-icon" onClick={() => p.actions.move('archive', 'Archivováno')} title="Archivovat (e)" aria-label="Archivovat">
          <ArchiveIcon />
        </button>
        <button className="tb-icon" onClick={() => p.actions.trash()} title={m.folderSpecialUse === 'trash' ? 'Smazat trvale (Delete)' : 'Koš (Delete)'} aria-label="Koš">
          <TrashIcon />
        </button>
        <button className="tb-icon" onClick={() => p.actions.move('junk', 'Označeno jako spam')} title="Spam (!)" aria-label="Spam">
          <SpamIcon />
        </button>
        <button
          onClick={async () => (await p.actions.flag({ flagged: !m.flags.flagged }), setRev((r) => r + 1))}
          title="Hvězdička (s)"
          aria-label="Hvězdička"
          aria-pressed={m.flags.flagged}
          className={`tb-icon ${m.flags.flagged ? 'on' : ''}`}
        >
          <StarIcon fill={m.flags.flagged} />
        </button>
        <button className="tb-icon" onClick={() => p.actions.editTags()} title="Štítky (l)" aria-label="Štítky">
          <TagIcon />
        </button>
        <button className="tb-icon" onClick={() => p.actions.flag({ seen: false }, 'Označeno jako nepřečtené')} title="Nepřečtené (u)" aria-label="Označit jako nepřečtené">
          <UnreadIcon />
        </button>
        <span className="move-select" title="Přesunout do složky">
          <FolderSelect
            accountId={m.accountId}
            folders={folders}
            options={[
              { value: '', label: 'Přesunout…' },
              ...folders.filter((f) => f.path !== m.folder).map((f) => ({ value: f.path, label: folderLabels(folders).get(f.path) ?? f.path })),
            ]}
            value=""
            onChange={(v) => v && p.actions.move(v, `Přesunuto do ${folderLabels(folders).get(v) ?? v}`)}
            guard={p.guard}
          />
        </span>
        {m.folderSpecialUse === 'trash' && (
          <button className="danger" onClick={() => p.actions.deleteForever()}>
            Smazat trvale
          </button>
        )}
        {!p.standalone && (
          <button className="tb-icon open-window" onClick={() => void api.openMessageWindow(m.id)} title="Otevřít zprávu v samostatném okně (dvojklik na zprávu v seznamu)" aria-label="Otevřít v samostatném okně">
            <NewWindowIcon />
          </button>
        )}
      </div>

      <div className="reader-scroll">
        <div className="subject-row">
          <h1 className="subject">{m.subject || '(bez předmětu)'}</h1>
          {m.receipts?.length ? (
            <div className="row-tags">
              <Receipts receipts={m.receipts} long />
            </div>
          ) : null}
          {visibleTags(m.flags.keywords).length > 0 && (
            <div className="row-tags">
              {visibleTags(m.flags.keywords).map((k) => (
                <Tag key={k} name={k} onOpen={p.onTag} />
              ))}
            </div>
          )}
          {/* No note yet: just the "+ Poznámka" link at the end of the subject line (the form opens below it). */}
          {!hasNote && <AnnotationCard key={`${m.id}-${rev}`} m={m} guard={p.guard} onSaved={() => setRev((r) => r + 1)} />}
        </div>

        {others.length > 0 && <Thread key={m.id} thread={thread} currentId={m.id} guard={p.guard} darkMail={darkMail} onOpen={p.onOpenMessage} />}

        {hasNote && <AnnotationCard key={`${m.id}-${rev}`} m={m} guard={p.guard} onSaved={() => setRev((r) => r + 1)} />}

        <div className="msg-head">
          <SenderAvatar address={m.from?.address} name={who(m.from)} guard={p.guard} />
          <div className="msg-meta">
            <div>
              <strong>{who(m.from)}</strong> <span className="muted">&lt;{m.from?.address}&gt;</span>
            </div>
            <div className="muted small">Komu: {m.to.map(full).join(', ')}</div>
            {m.cc.length > 0 && <div className="muted small">Kopie: {m.cc.map(full).join(', ')}</div>}
            {m.bcc.length > 0 && <div className="muted small">Skrytá: {m.bcc.map(full).join(', ')}</div>}
          </div>
          <div className="muted small right">
            {fmtDate(m.date, true)}
            <br />
            {account?.name} · {FOLDER_LABEL[m.folderSpecialUse ?? ''] ?? m.folder}
          </div>
        </div>

        {/* The controls under the header. A narrow reader: one group per row, all on the left, the format
            switch last before the attachments. A wide one: the groups side by side, the format switch first. */}
        <div className="msg-bar">
          <TrackButton m={m} className="track-chip" />
          {foreignSender && (
            <span className="rule-bar">
                <span className="muted small">Vše od:</span>
                <button className="chip" onClick={() => p.onQuickRule({ from: m.from!, accountId: m.accountId, scope: 'address', action: 'move', mode: 'once' })} title="Přesunout, smazat nebo označit všechny zprávy od této adresy">
                  od {m.from!.address}…
                </button>
                <button className="chip" onClick={() => p.onQuickRule({ from: m.from!, accountId: m.accountId, scope: 'domain', action: 'move', mode: 'once' })} title="Přesunout, smazat nebo označit všechny zprávy z této domény">
                  z {domainOf(m.from!.address)}…
                </button>
                <button className="chip" onClick={() => p.onQuickRule({ from: m.from!, accountId: m.accountId, scope: 'address', action: 'move', mode: 'rule' })} title="Automaticky pro novou poštu">
                  + pravidlo
                </button>
              </span>
            )}
          {m.html && htmlOn && !source && hasRemote && (
            <RemoteImagesNote m={m} shown={allowRemote} onShow={setAllowRemote} onChanged={(r) => setM({ ...m, remoteImages: r })} guard={p.guard} />
          )}
          <span className="format-bar">
            <span className="seg" role="group" aria-label="Formát zprávy">
              {m.html && (
                <button className={`chip ${htmlOn && !source ? 'on' : ''}`} onClick={() => (setShowHtml(true), setSource(false))} aria-pressed={htmlOn && !source} title="Zobrazit zprávu tak, jak ji odesílatel navrhl">
                  HTML
                </button>
              )}
              <button className={`chip ${(!htmlOn || !m.html) && !source ? 'on' : ''}`} onClick={() => (setShowHtml(false), setSource(false))} aria-pressed={(!htmlOn || !m.html) && !source} title="Zobrazit jen prostý text">
                Text
              </button>
              <button className={`chip ${source ? 'on' : ''}`} onClick={() => setSource(true)} aria-pressed={source} title="Zdrojový kód zprávy: hlavičky a části tak, jak jsou na serveru">
                Zdroj
              </button>
            </span>
            {m.html && htmlOn && !source && appDark && (
              <span className="seg" role="group" aria-label="Barvy e-mailu">
                <button className={`chip ${darkMail ? 'on' : ''}`} onClick={() => setDarkMail(true)} aria-pressed={darkMail} title="Překreslit e-mail do tmavých barev">
                  ☾ Tmavé
                </button>
                <button className={`chip ${!darkMail ? 'on' : ''}`} onClick={() => setDarkMail(false)} aria-pressed={!darkMail} title="Zobrazit e-mail v barvách, jak ho odesílatel poslal">
                  ☀ Původní
                </button>
              </span>
            )}
          </span>
          <Attachments files={m.attachments.filter((a) => !a.inline)} guard={p.guard} />
        </div>

        <div className="body">{source ? <SourceView id={m.id} /> : m.html && htmlOn ? <HtmlBody html={m.html} allowRemote={allowRemote} darkMail={darkMail} /> : <TextBody text={m.text} />}</div>
      </div>
    </section>
  );
}

const isDraft = (t: MessageSummary) => t.flags.draft || t.folderSpecialUse === 'drafts';

const czCount = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);

/**
 * The conversation: every message of the thread in order, each on its own card. A card opens in
 * place (whole text, attachments); "Otevřít" makes it the main message. The one shown below is
 * marked. Long threads show the first and the last three, the middle folded.
 */
function Thread({ thread: all, currentId, guard, darkMail, onOpen }: { thread: MessageSummary[]; currentId: number; guard: Guard; darkMail: boolean; onOpen: (id: number) => void }) {
  // Deleted mail (Trash, Spam, including deleted drafts) is left out, unless it is the message being
  // shown; drafts still in Drafts stay, marked "Koncept". The same message in more folders or accounts (a copy in
  // Archive, two accounts on one mailbox) is shown once: the shown message's copy, else the first one.
  const thread = useMemo(() => {
    const cur = all.find((t) => t.id === currentId);
    const seen = new Set<string>(cur?.messageId ? [cur.messageId] : []);
    return all.filter((t) => {
      if (t.id === currentId) return true;
      if (t.folderSpecialUse === 'trash' || t.folderSpecialUse === 'junk') return false;
      if (!t.messageId) return true;
      if (seen.has(t.messageId)) return false;
      seen.add(t.messageId);
      return true;
    });
  }, [all, currentId]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [showAll, setShowAll] = useState(thread.length <= 6);
  const others = thread.filter((t) => t.id !== currentId);
  const allOpen = others.every((t) => open.has(t.id));
  const toggle = (id: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const [expanded, setExpanded] = useState(false);
  if (thread.length < 2) return null;
  const count = `${thread.length} ${czCount(thread.length, 'zpráva', 'zprávy', 'zpráv')}`;
  if (!expanded) {
    // Closed at first: one line saying there is a conversation, who is in it and how recent.
    const people = [...new Set(thread.map((t) => who(t.from)).filter(Boolean))];
    const pos = thread.findIndex((t) => t.id === currentId) + 1;
    const last = thread[thread.length - 1]!;
    return (
      <button className="thread-summary" onClick={() => setExpanded(true)} title="Zobrazit celé vlákno">
        <span className="thread-caret">▸</span>
        <strong>Vlákno · {count}</strong>
        <span className="muted ellipsis">
          {people.slice(0, 3).join(', ')}
          {people.length > 3 ? ` a ${people.length - 3} další` : ''}
        </span>
        <span className="muted thread-summary-end">
          {pos === thread.length ? 'tato je poslední' : `tato je ${pos}. · poslední ${fmtDate(last.date)}`}
        </span>
      </button>
    );
  }
  const shown = showAll ? thread : [thread[0]!, ...thread.slice(-3)];
  const hidden = thread.length - shown.length;
  return (
    <section className="thread-view">
      <div className="thread-head">
        <button className="link thread-collapse" onClick={() => setExpanded(false)} title="Skrýt vlákno">
          <span className="thread-caret">▾</span> Vlákno · {count}
        </button>
        <button
          className="link"
          onClick={() => {
            if (allOpen) setOpen(new Set());
            else {
              setOpen(new Set(others.map((t) => t.id)));
              setShowAll(true);
            }
          }}
        >
          {allOpen ? 'Sbalit vše' : 'Rozbalit vše'}
        </button>
      </div>
      {shown.map((t, i) => (
        <div key={t.id} className="thread-slot">
          {hidden > 0 && i === 1 && (
            <button className="thread-more" onClick={() => setShowAll(true)}>
              … {hidden} {czCount(hidden, 'další zpráva', 'další zprávy', 'dalších zpráv')}
            </button>
          )}
          {t.id === currentId ? (
            <div className="thread-card current">
              <div className="thread-row">
                <Avatar address={t.from?.address} name={who(t.from)} />
                <span className="thread-from">{who(t.from)}</span>
                <span className="thread-snippet">tato zpráva · zobrazená níže</span>
                <span className="muted">{fmtDate(t.date)}</span>
              </div>
            </div>
          ) : (
            <ThreadCard t={t} open={open.has(t.id)} onToggle={() => toggle(t.id)} guard={guard} darkMail={darkMail} onOpen={onOpen} />
          )}
        </div>
      ))}
    </section>
  );
}

function ThreadCard({ t, open, onToggle, guard, darkMail, onOpen }: { t: MessageSummary; open: boolean; onToggle: () => void; guard: Guard; darkMail: boolean; onOpen: (id: number) => void }) {
  const [msg, setMsg] = useState<MessageView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open || msg) return;
    let alive = true;
    api
      .message(t.id)
      .then((x) => {
        if (!alive) return;
        const inline = !!x.html && /\bcid:/i.test(x.html);
        setMsg(inline ? { ...x, html: x.html!.replace(/(["'(])cid:[^"'\s)>]+/gi, '$1' + BLANK) } : x);
        if (inline) {
          void api
            .messageInlineHtml(x.id)
            .then((html) => alive && setMsg((cur) => (cur ? { ...cur, html } : cur)))
            .catch(() => undefined);
        }
      })
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [open, t.id, msg]);
  const to = [...t.to, ...t.cc].map((a) => a.name || a.address).join(', ');
  return (
    <div className={`thread-card ${open ? 'open' : ''} ${isDraft(t) ? 'draft' : t.flags.seen ? '' : 'unread'}`}>
      <button className="thread-row" onClick={onToggle} title={open ? 'Sbalit' : 'Rozbalit'}>
        <Avatar address={t.from?.address} name={who(t.from)} />
        <span className="thread-from">
          {isDraft(t) && <span className="draft-badge">Koncept</span>}
          {who(t.from)}
        </span>
        <span className="muted thread-snippet">{open ? `komu: ${to}` : t.snippet}</span>
        <span className="muted">{fmtDate(t.date, open)}</span>
      </button>
      {open && (
        <div className="thread-body">
          {err && <div className="error">{err}</div>}
          {!msg && !err && <div className="muted">Načítám…</div>}
          {msg && (
            <>
              <Attachments files={msg.attachments.filter((a) => !a.inline)} guard={guard} />
              {msg.html ? (
                <HtmlBody html={msg.html} allowRemote={msg.remoteImages.message || msg.remoteImages.sender} darkMail={darkMail} compact />
              ) : (
                <TextBody text={msg.text} />
              )}
              <div className="thread-actions">
                <button onClick={() => onOpen(t.id)} title={isDraft(t) ? 'Otevřít koncept (upravit a odeslat)' : 'Zobrazit jako hlavní zprávu (odpovědět, přesunout…)'}>
                  {isDraft(t) ? 'Otevřít koncept' : 'Otevřít zprávu'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
