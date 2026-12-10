import { useEffect, useState, type ReactNode } from 'react';
import { api, type AccountView } from './api.js';
import { TRASH_RETENTION } from './util.js';
import { DEFAULT_LAYOUT, setLayout, useLayout } from './layout.js';
import type { AiPermissionLevel } from '../core/types.js';
import { getTheme, setTheme, type ThemeMode } from './theme.js';
import { HtmlBody } from './Reader.js';
import { ACTIONS, comboLabel, comboOf, effective, normCombo, useShortcuts } from './shortcuts.js';

const OPEN_KEY = (id: string) => `settings.open.${id}`;
/** Chapters open by default; the rest start folded. What the user opens or folds is remembered. */
const OPEN_BY_DEFAULT = new Set(['accounts']);
const CHAPTERS = ['accounts', 'mcp', 'appearance', 'shortcuts', 'sync', 'habits', 'avatars', 'about'];
const isOpen = (id: string) => {
  const v = localStorage.getItem(OPEN_KEY(id));
  return v === null ? OPEN_BY_DEFAULT.has(id) : v === '1';
};
const openListeners = new Set<() => void>();

/** Open (or fold) a chapter of the settings, e.g. "about" from the update notice. */
export function openChapter(id: string, open = true) {
  localStorage.setItem(OPEN_KEY(id), open ? '1' : '0');
  for (const l of openListeners) l();
}

/** A foldable chapter of the settings: the header (title, optional buttons) toggles the content. */
function Chapter(p: { id: string; title: ReactNode; extra?: ReactNode; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => isOpen(p.id));
  useEffect(() => {
    const l = () => setOpen(isOpen(p.id));
    openListeners.add(l);
    return () => void openListeners.delete(l);
  }, [p.id]);
  return (
    <div className={`card chapter ${open ? 'open' : ''} ${p.className ?? ''}`} id={p.id}>
      <div className="chapter-head">
        <button className="chapter-toggle" aria-expanded={open} onClick={() => openChapter(p.id, !open)}>
          <span className="chevron">▸</span>
          <h2>{p.title}</h2>
        </button>
        {open && p.extra}
      </div>
      {open && <div className="chapter-body">{p.children}</div>}
    </div>
  );
}


type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

interface Preset {
  imap: [string, number, boolean];
  smtp: [string, number, boolean];
  note?: string;
}

/** Common providers: host, port, implicit TLS. */
const PRESETS: Record<string, Preset> = {
  'seznam.cz': { imap: ['imap.seznam.cz', 993, true], smtp: ['smtp.seznam.cz', 465, true], note: 'Na Seznamu může být potřeba povolit přístup pro jiné aplikace (Nastavení → Bezpečnost).' },
  'email.cz': { imap: ['imap.seznam.cz', 993, true], smtp: ['smtp.seznam.cz', 465, true] },
  'post.cz': { imap: ['imap.seznam.cz', 993, true], smtp: ['smtp.seznam.cz', 465, true] },
  'centrum.cz': { imap: ['imap.centrum.cz', 993, true], smtp: ['smtp.centrum.cz', 465, true] },
  'atlas.cz': { imap: ['imap.atlas.cz', 993, true], smtp: ['smtp.atlas.cz', 465, true] },
  'volny.cz': { imap: ['imap.volny.cz', 993, true], smtp: ['smtp.volny.cz', 465, true] },
  'gmail.com': { imap: ['imap.gmail.com', 993, true], smtp: ['smtp.gmail.com', 465, true], note: 'Gmail vyžaduje heslo aplikace (Google účet → Zabezpečení → Hesla aplikací).' },
  'outlook.com': { imap: ['outlook.office365.com', 993, true], smtp: ['smtp-mail.outlook.com', 587, false] },
  'hotmail.com': { imap: ['outlook.office365.com', 993, true], smtp: ['smtp-mail.outlook.com', 587, false] },
  'icloud.com': { imap: ['imap.mail.me.com', 993, true], smtp: ['smtp.mail.me.com', 587, false], note: 'iCloud vyžaduje heslo pro aplikace.' },
};

const LEVELS: { id: AiPermissionLevel; title: string; desc: string }[] = [
  { id: 'read', title: 'Jen číst', desc: 'AI může hledat a číst poštu, nic nemění.' },
  { id: 'draft', title: 'Koncepty', desc: 'AI třídí, označuje, píše poznámky a koncepty. Nic neodešle.' },
  { id: 'send_with_approval', title: 'Odeslat se schválením', desc: 'AI připraví e-mail, odejde až po vašem schválení.' },
  { id: 'send', title: 'Odesílat samostatně', desc: 'AI odesílá bez ptaní. Vše je v aktivitě AI.' },
];

interface Form {
  name: string;
  email: string;
  displayName: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  user: string;
  password: string;
  signature: string;
  messageFormat: 'html' | 'text';
  signatureHtml: string;
  initialSyncDays: number;
  syncIntervalMinutes: number;
  trashRetentionDays: number;
  level: AiPermissionLevel;
  allowMove: boolean;
  allowTrash: boolean;
  allowPermanentDelete: boolean;
}

const blank: Form = {
  name: '',
  email: '',
  displayName: '',
  imapHost: '',
  imapPort: 993,
  imapSecure: true,
  smtpHost: '',
  smtpPort: 465,
  smtpSecure: true,
  user: '',
  password: '',
  signature: '',
  messageFormat: 'html',
  signatureHtml: '',
  initialSyncDays: 90,
  syncIntervalMinutes: 5,
  trashRetentionDays: 0,
  level: 'draft',
  allowMove: true,
  allowTrash: true,
  allowPermanentDelete: false,
};

const fromAccount = (a: AccountView): Form => ({
  name: a.name,
  email: a.email,
  displayName: a.displayName,
  imapHost: a.imap.host,
  imapPort: a.imap.port,
  imapSecure: a.imap.secure,
  smtpHost: a.smtp.host,
  smtpPort: a.smtp.port,
  smtpSecure: a.smtp.secure,
  user: a.imap.user,
  password: '',
  signature: a.signature,
  messageFormat: a.settings.messageFormat ?? 'html',
  signatureHtml: a.settings.signatureHtml ?? '',
  initialSyncDays: a.settings.initialSyncDays,
  syncIntervalMinutes: a.settings.syncIntervalMinutes,
  trashRetentionDays: a.settings.trashRetentionDays ?? 0,
  level: a.aiPolicy.level,
  allowMove: a.aiPolicy.allowMove,
  allowTrash: a.aiPolicy.allowTrash,
  allowPermanentDelete: a.aiPolicy.allowPermanentDelete,
});

function AccountEditor({ account, onDone, guard, notifyAdded }: { account: AccountView | null; onDone: () => void; guard: Guard; notifyAdded: (t: string) => void }) {
  const [f, setF] = useState<Form>(account ? fromAccount(account) : blank);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const domain = f.email.split('@')[1]?.toLowerCase() ?? '';
  const preset = PRESETS[domain];

  // New accounts: servers stay empty and are discovered by the core when saving, unless the user
  // opened "Servery" and filled or discovered them (manual = true).
  const [manual, setManual] = useState(!!account);
  const [found, setFound] = useState<string | null>(null);
  const SERVER_KEYS = new Set<keyof Form>(['imapHost', 'imapPort', 'imapSecure', 'smtpHost', 'smtpPort', 'smtpSecure', 'user']);
  const setField = <K extends keyof Form>(k: K, v: Form[K]) => {
    if (SERVER_KEYS.has(k)) setManual(true);
    set(k, v);
  };

  const discoverNow = async () => {
    if (!domain) return;
    setFound('Hledám nastavení…');
    const r = await guard(api.discover(f.email));
    if (!r) {
      const p = PRESETS[domain];
      setF((x) => ({
        ...x,
        imapHost: p ? p.imap[0] : `imap.${domain}`,
        imapPort: p ? p.imap[1] : 993,
        imapSecure: p ? p.imap[2] : true,
        smtpHost: p ? p.smtp[0] : `smtp.${domain}`,
        smtpPort: p ? p.smtp[1] : 465,
        smtpSecure: p ? p.smtp[2] : true,
      }));
      setFound('Automaticky nenalezeno – doplněn odhad, zkontrolujte ho.');
    } else {
      setF((x) => ({
        ...x,
        imapHost: r.imap.host,
        imapPort: r.imap.port,
        imapSecure: r.imap.secure,
        smtpHost: r.smtp.host,
        smtpPort: r.smtp.port,
        smtpSecure: r.smtp.secure,
        user: r.imap.user === x.email ? '' : r.imap.user,
      }));
      setFound(`Nalezeno přes ${r.source}`);
    }
    setManual(true);
  };

  const toggleServers = () => {
    const open = !advanced;
    setAdvanced(open);
    if (open && !account && !manual && domain) void discoverNow();
  };

  const save = async () => {
    setBusy(true);
    const user = f.user || f.email;
    const common = {
      name: f.name || f.email,
      displayName: f.displayName,
      imap: { host: f.imapHost, port: f.imapPort, secure: f.imapSecure, user },
      smtp: { host: f.smtpHost, port: f.smtpPort, secure: f.smtpSecure, user },
      signature: f.signature,
      settings: {
        initialSyncDays: f.initialSyncDays,
        syncIntervalMinutes: f.syncIntervalMinutes,
        trashRetentionDays: f.trashRetentionDays,
        messageFormat: f.messageFormat,
        signatureHtml: f.signatureHtml,
      },
      aiPolicy: { level: f.level, allowMove: f.allowMove, allowTrash: f.allowTrash, allowPermanentDelete: f.allowPermanentDelete },
    };
    let ok: unknown;
    if (account) {
      ok = await guard(api.updateAccount(account.id, { ...common, ...(f.password ? { imapPassword: f.password, smtpPassword: f.password } : {}) }), 'Účet uložen');
    } else {
      const input = manual ? common : { ...common, imap: undefined, smtp: undefined };
      const r = await guard(api.addAccount({ ...input, email: f.email, imapPassword: f.password }));
      if (r) notifyAdded(r.discoveredVia ? `Účet přidán (servery zjištěny přes ${r.discoveredVia}), synchronizuji…` : 'Účet přidán, synchronizuji…');
      ok = r;
    }
    setBusy(false);
    if (ok) onDone();
  };

  const runTest = async () => {
    if (!account) return;
    setTest('Testuji…');
    const r = await guard(api.testAccount(account.id));
    setTest(r ? `IMAP: ${r.imap.ok ? '✓' : `✗ ${r.imap.error}`}   SMTP: ${r.smtp.ok ? '✓' : `✗ ${r.smtp.error}`}` : null);
  };

  const remove = async () => {
    if (!account || !confirm(`Odebrat účet ${account.email}? Lokální kopie pošty se smaže, na serveru zůstane vše.`)) return;
    if (await guard(api.removeAccount(account.id), 'Účet odebrán')) onDone();
  };

  return (
    <div className="card">
      <h2>{account ? account.email : 'Přidat účet'}</h2>
      <div className="grid2">
        <label className="field">
          <span>E-mail</span>
          <input type="email" value={f.email} disabled={!!account} onChange={(e) => set('email', e.target.value)} autoFocus={!account} />
        </label>
        <label className="field">
          <span>Heslo</span>
          <input type="password" value={f.password} placeholder={account ? '(beze změny)' : ''} onChange={(e) => set('password', e.target.value)} />
        </label>
        <label className="field">
          <span>Jméno odesílatele</span>
          <input value={f.displayName} onChange={(e) => set('displayName', e.target.value)} placeholder="Jan Novák" />
        </label>
        <label className="field">
          <span>Název účtu</span>
          <input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={f.email || 'Práce'} />
        </label>
      </div>
      {preset?.note && <p className="hint">{preset.note}</p>}

      <div className="servers-head">
        <button className="link" onClick={toggleServers}>
          {advanced ? '▾' : '▸'} Servery
        </button>
        <span className="hint">{found ?? (!account && !manual ? 'zjistí se automaticky z e-mailu' : '')}</span>
        {advanced && !account && domain && (
          <button className="link" onClick={discoverNow}>
            Zjistit znovu
          </button>
        )}
      </div>
      {advanced && (
        <div className="grid3">
          <label className="field">
            <span>IMAP server</span>
            <input value={f.imapHost} onChange={(e) => setField('imapHost', e.target.value)} />
          </label>
          <label className="field small">
            <span>Port</span>
            <input type="number" value={f.imapPort} onChange={(e) => setField('imapPort', Number(e.target.value))} />
          </label>
          <label className="check">
            <input type="checkbox" checked={f.imapSecure} onChange={(e) => setField('imapSecure', e.target.checked)} /> SSL/TLS
          </label>
          <label className="field">
            <span>SMTP server</span>
            <input value={f.smtpHost} onChange={(e) => setField('smtpHost', e.target.value)} />
          </label>
          <label className="field small">
            <span>Port</span>
            <input type="number" value={f.smtpPort} onChange={(e) => setField('smtpPort', Number(e.target.value))} />
          </label>
          <label className="check">
            <input type="checkbox" checked={f.smtpSecure} onChange={(e) => setField('smtpSecure', e.target.checked)} /> SSL/TLS <span className="muted">(vypnuto = STARTTLS)</span>
          </label>
          <label className="field">
            <span>Uživatel</span>
            <input value={f.user} placeholder={f.email} onChange={(e) => setField('user', e.target.value)} />
          </label>
          <label className="field small">
            <span>Stáhnout dní</span>
            <input type="number" value={f.initialSyncDays} onChange={(e) => set('initialSyncDays', Number(e.target.value))} title="0 = vše" />
          </label>
          <label className="field small">
            <span>Sync (min)</span>
            <input type="number" value={f.syncIntervalMinutes} onChange={(e) => set('syncIntervalMinutes', Number(e.target.value))} />
          </label>
        </div>
      )}

      <h3>Koš</h3>
      <label className="field">
        <span>Zprávy v koši trvale mazat</span>
        <select value={f.trashRetentionDays} onChange={(e) => set('trashRetentionDays', Number(e.target.value))}>
          {TRASH_RETENTION.map(([d, label]) => (
            <option key={d} value={d}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">Počítá se od chvíle, kdy zpráva do koše přišla. Trvale smazané zprávy nejde vrátit.</p>

      <h3>Zprávy a podpis</h3>
      <label className="field">
        <span>Formát zpráv</span>
        <select value={f.messageFormat} onChange={(e) => set('messageFormat', e.target.value as Form['messageFormat'])}>
          <option value="html">HTML: zobrazovat i odesílat v HTML (s HTML podpisem)</option>
          <option value="text">Prostý text: zobrazovat i odesílat jako text</option>
        </select>
      </label>
      <p className="hint">
        HTML zprávy se odesílají i s textovou verzí pro programy, které HTML neumí. U jednotlivé zprávy můžete zobrazení vždy přepnout
        tlačítky HTML / Text.
      </p>
      <label className="field">
        <span>HTML podpis</span>
        <textarea rows={5} className="mono" value={f.signatureHtml} onChange={(e) => set('signatureHtml', e.target.value)} placeholder="<p>Jméno<br>Firma</p>" />
      </label>
      {account && (
        <button
          onClick={async () => {
            const sig = await guard(api.signatureFromSent(account.id));
            if (sig) set('signatureHtml', sig);
            else if (sig === null) alert('V odeslaných zprávách jsem podpis nenašel. Vložte jeho HTML ručně.');
          }}
          title="Najde podpis v nejnovější odeslané zprávě, kde ho označil poštovní program (Thunderbird, Gmail…)"
        >
          Převzít z odeslané zprávy
        </button>
      )}
      {f.signatureHtml.trim() && (
        <div className="signature-preview">
          <span className="muted">Náhled</span>
          <HtmlBody html={f.signatureHtml} allowRemote />
        </div>
      )}
      <label className="field">
        <span>Textový podpis</span>
        <textarea rows={3} value={f.signature} onChange={(e) => set('signature', e.target.value)} />
      </label>
      <p className="hint">Pro textové zprávy a textovou verzi HTML zpráv. Když je prázdný, použije se HTML podpis převedený na text.</p>

      <h3>Oprávnění AI</h3>
      <div className="levels">
        {LEVELS.map((l) => (
          <label key={l.id} className={`level ${f.level === l.id ? 'on' : ''}`}>
            <input type="radio" name="level" checked={f.level === l.id} onChange={() => set('level', l.id)} />
            <strong>{l.title}</strong>
            <span className="muted">{l.desc}</span>
          </label>
        ))}
      </div>
      <div className="checks">
        <label className="check">
          <input type="checkbox" checked={f.allowMove} disabled={f.level === 'read'} onChange={(e) => set('allowMove', e.target.checked)} /> Přesouvat a archivovat
        </label>
        <label className="check">
          <input type="checkbox" checked={f.allowTrash} disabled={f.level === 'read'} onChange={(e) => set('allowTrash', e.target.checked)} /> Mazat do koše
        </label>
        <label className="check warn">
          <input type="checkbox" checked={f.allowPermanentDelete} disabled={f.level === 'read'} onChange={(e) => set('allowPermanentDelete', e.target.checked)} /> Trvale mazat (nevratné)
        </label>
      </div>

      <div className="actions">
        <button className="primary" disabled={busy || !f.email || (!account && !f.password)} onClick={save}>
          {busy ? (account || manual ? 'Ověřuji…' : 'Zjišťuji servery a ověřuji…') : account ? 'Uložit' : 'Přidat účet'}
        </button>
        <button onClick={onDone}>Zrušit</button>
        {account && <button onClick={runTest}>Otestovat připojení</button>}
        <span className="grow" />
        {account && (
          <button className="danger" onClick={remove}>
            Odebrat účet
          </button>
        )}
      </div>
      {test && <p className="hint mono">{test}</p>}
    </div>
  );
}

function McpCard({ guard }: { guard: Guard }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.mcpInfo>> | null>(null);
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    void guard(api.mcpInfo()).then((i) => i && setInfo(i));
  }, [guard]);
  if (!info) return null;
  const copy = (s: string) => void navigator.clipboard.writeText(s);
  return (
    <Chapter id="mcp" title="Připojení AI (MCP)">
      <p>
        Stav: {info.url && !info.error ? <span className="ok">● běží na {info.url}</span> : <span className="warn">● {info.error ?? 'neběží'}</span>}
      </p>
      <div className="snippet">
        <div className="snippet-head">
          <span>Claude Code (doporučeno)</span>
          <button className="link" onClick={() => copy(info.claudeCodeStdio)}>
            Kopírovat
          </button>
        </div>
        <pre>{info.claudeCodeStdio}</pre>
      </div>
      <div className="snippet">
        <div className="snippet-head">
          <span>Claude Desktop – claude_desktop_config.json</span>
          <button className="link" onClick={() => copy(info.claudeDesktopJson)}>
            Kopírovat
          </button>
        </div>
        <pre>{info.claudeDesktopJson}</pre>
      </div>
      <div className="snippet">
        <div className="snippet-head">
          <span>HTTP s tokenem (jiní klienti)</span>
          <span>
            <button className="link" onClick={() => setReveal(!reveal)}>
              {reveal ? 'Skrýt' : 'Ukázat'} token
            </button>{' '}
            <button className="link" onClick={() => copy(info.claudeCodeHttp)}>
              Kopírovat
            </button>
          </span>
        </div>
        <pre>{reveal ? info.claudeCodeHttp : info.claudeCodeHttp.replace(info.token, '••••••••')}</pre>
      </div>
      <p className="hint">Stdio varianta se připojí k této běžící aplikaci, takže AI vidí stejná data a stejné změny jako vy.</p>
    </Chapter>
  );
}

function AboutCard({ guard }: { guard: Guard }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.appInfo>> | null>(null);
  const [update, setUpdate] = useState<Awaited<ReturnType<typeof api.checkForUpdate>> | null>(null);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    setUpdate((await guard(api.checkForUpdate())) ?? null);
    setChecking(false);
  };
  useEffect(() => {
    void guard(api.appInfo()).then((i) => i && setInfo(i));
    void check();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info) return null;
  const open = (url: string) => void guard(api.openExternal(url));
  const built = info.builtAt ? new Date(info.builtAt).toLocaleString('cs-CZ', { dateStyle: 'long', timeStyle: 'short' }) : '–';
  return (
    <Chapter id="about" className="about" title="O aplikaci">
      <div className="card-head">
        <div>
          <div className="about-title">
            <strong>{info.name}</strong> <span className="pill">verze {info.version}</span>
            {!info.packaged && <span className="pill">spuštěno ze zdrojového kódu</span>}
          </div>
        </div>
      </div>
      <p>{info.description}</p>
      <dl className="about-grid">
        <dt>Autor</dt>
        <dd>{info.author}</dd>
        <dt>Licence</dt>
        <dd>{info.license} (svobodný software, bez záruky)</dd>
        <dt>Sestaveno</dt>
        <dd>{built}</dd>
        <dt>Aktualizace</dt>
        <dd>
          {checking ? (
            <span className="muted">Zjišťuji…</span>
          ) : !update ? (
            <span className="muted">–</span>
          ) : update.error ? (
            <span className="muted">Nepodařilo se zjistit ({update.error}).</span>
          ) : update.newer ? (
            <span className="warn">
              Je dostupná verze <strong>{update.latest}</strong>
              {update.publishedAt ? ` z ${new Date(update.publishedAt).toLocaleDateString('cs-CZ')}` : ''}.{' '}
              <button className="link" onClick={() => open(info.latestInstaller)}>
                Stáhnout instalátor
              </button>{' '}
              ·{' '}
              <button className="link" onClick={() => open(update.url)}>
                Co je nového
              </button>
            </span>
          ) : (
            <span className="ok">
              Máte nejnovější verzi{update.latest && update.latest !== info.version ? ` (poslední vydaná je ${update.latest})` : ''}.
            </span>
          )}{' '}
          <button className="link" disabled={checking} onClick={check}>
            Zkontrolovat znovu
          </button>
        </dd>
        <dt>Odkazy</dt>
        <dd className="about-links">
          <button className="link" onClick={() => open(info.repo)}>
            GitHub
          </button>
          <button className="link" onClick={() => open(info.latestRelease)}>
            Nejnovější verze
          </button>
          <button className="link" onClick={() => open(info.releases)}>
            Všechna vydání
          </button>
          <button className="link" onClick={() => open(info.guide)}>
            Návod
          </button>
          <button className="link" onClick={() => open(`${info.repo}/issues`)}>
            Nahlásit chybu
          </button>
        </dd>
        <dt>Data</dt>
        <dd>
          <code>{info.dataDir}</code>{' '}
          <button className="link" onClick={() => void guard(api.openDataDir())}>
            Otevřít složku
          </button>
        </dd>
        <dt>Prostředí</dt>
        <dd className="muted small">
          Electron {info.runtime.electron} · Chromium {info.runtime.chromium} · Node {info.runtime.node} · {info.runtime.os}
        </dd>
      </dl>
    </Chapter>
  );
}

function LayoutChooser() {
  const l = useLayout();
  return (
    <>
      <h3>Rozložení pošty</h3>
      <div className="chips">
        <button className={`chip ${l.orientation === 'columns' ? 'on' : ''}`} onClick={() => setLayout({ orientation: 'columns' })}>
          ◫ Sloupce (zpráva vedle seznamu)
        </button>
        <button className={`chip ${l.orientation === 'rows' ? 'on' : ''}`} onClick={() => setLayout({ orientation: 'rows' })}>
          ⬒ Pod sebou (zpráva pod seznamem)
        </button>
        <button className="chip" onClick={() => setLayout({ ...DEFAULT_LAYOUT, orientation: l.orientation })} title="Vrátit výchozí šířky a výšky panelů">
          Výchozí velikosti
        </button>
      </div>
      <p className="hint">Šířky panelů (postranní panel, seznam, chat) a výšku seznamu změníš tažením za jejich okraj; dvojklik na okraj vrátí výchozí velikost.</p>
    </>
  );
}

function AppearanceCard() {
  const [theme, setThemeState] = useState<ThemeMode>(getTheme());
  const choose = (t: ThemeMode) => {
    setTheme(t);
    setThemeState(t);
  };
  return (
    <Chapter id="appearance" title="Vzhled">
      <div className="chips">
        {[
          ['system', 'Podle systému'],
          ['light', 'Světlý'],
          ['dark', 'Tmavý'],
        ].map(([k, v]) => (
          <button key={k} className={`chip ${theme === k ? 'on' : ''}`} onClick={() => choose(k as ThemeMode)}>
            {v}
          </button>
        ))}
      </div>
      <LayoutChooser />
    </Chapter>
  );
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'právě teď';
  if (m < 60) return `před ${m} min`;
  if (m < 48 * 60) return `před ${Math.round(m / 60)} h`;
  return new Date(iso).toLocaleDateString('cs-CZ');
};

/** Sharing guidelines, rules and AI settings with the user's other computers through a folder. */
function SyncCard({ guard }: { guard: Guard }) {
  const [st, setSt] = useState<Awaited<ReturnType<typeof api.syncStatus>> | null>(null);
  const [candidates, setCandidates] = useState<{ path: string; label: string }[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    void api.syncStatus().then((s) => {
      setSt(s);
      setName((n) => n || s.settings.deviceName);
    });
  useEffect(() => {
    load();
    void api.syncFolderCandidates().then(setCandidates);
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (!st) return null;
  const on = !!st.settings.folder;
  const configure = async (patch: { folder?: string | null; deviceName?: string }, ok: string) => {
    setBusy(true);
    const r = await guard(api.syncConfigure(patch), ok);
    setBusy(false);
    if (r) setSt(r);
  };
  const choose = async (folder: string | null) => {
    if (!folder) return;
    await configure({ folder, deviceName: name }, 'Synchronizace zapnuta');
  };

  return (
    <Chapter id="sync" title="Synchronizace mezi počítači">
      <p className="hint">
        Pokyny pro AI, pravidla pošty a sdílená nastavení účtů (oprávnění AI, podpisy, formát zpráv, mazání koše) se přes společnou složku přenášejí na tvoje
        další počítače s touto aplikací. Účty se párují podle e-mailové adresy. Celé účty i s hesly a servery se sdílí jen zašifrované heslem synchronizace
        (níže). Každý počítač zapisuje jen do svého souboru, takže to funguje i přes Google Disk.
      </p>
      <label className="field">
        <span>Jméno tohoto počítače</span>
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => on && name.trim() && name !== st.settings.deviceName && void configure({ deviceName: name }, 'Uloženo')} />
      </label>
      {on ? (
        <>
          <div className="sync-state">
            <span className={`dot ${st.lastError ? 'bad' : 'ok'}`} />
            <div>
              <div>
                Synchronizuje se přes <strong>{st.settings.folder}</strong>
              </div>
              <div className="muted small">
                {st.lastError ? `Chyba: ${st.lastError}` : st.lastSyncAt ? `Naposledy ${ago(st.lastSyncAt)}` : 'Čeká na první synchronizaci'}
                {st.lastChanges.length > 0 && ` · poslední změny: ${st.lastChanges.slice(0, 3).join(', ')}${st.lastChanges.length > 3 ? '…' : ''}`}
              </div>
            </div>
          </div>
          <h3>Další počítače</h3>
          {st.devices.length ? (
            <ul className="sync-devices">
              {st.devices.map((d) => (
                <li key={d.deviceId}>
                  <strong>{d.deviceName}</strong> <span className="muted small">naposledy zapsal {ago(d.writtenAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Zatím žádný. Na dalším počítači zapni synchronizaci se stejnou složkou.</p>
          )}
          <SyncVault st={st} setSt={setSt} guard={guard} />
          <div className="actions wrap">
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = await guard(api.syncNow());
                setBusy(false);
                if (r) setSt(r.status);
              }}
            >
              {busy ? 'Synchronizuji…' : 'Synchronizovat teď'}
            </button>
            <button disabled={busy} onClick={async () => choose(await api.pickSyncFolder())}>
              Změnit složku…
            </button>
            <button className="danger" disabled={busy} onClick={() => confirm('Vypnout synchronizaci na tomto počítači? Pokyny a pravidla tu zůstanou.') && void configure({ folder: null }, 'Synchronizace vypnuta')}>
              Vypnout
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">Vypnuto. Vyber složku, kterou vidí všechny tvoje počítače:</p>
          <div className="actions wrap left">
            {candidates.map((c) => (
              <button key={c.path} className="primary" disabled={busy} onClick={() => void choose(c.path)}>
                {c.label}
              </button>
            ))}
            <button disabled={busy} onClick={async () => choose(await api.pickSyncFolder())}>
              Vybrat složku…
            </button>
          </div>
          <p className="hint">Aplikace v ní založí podsložku emailApp-sync. Na ostatních počítačích vyber stejné místo.</p>
        </>
      )}
    </Chapter>
  );
}

type SyncSt = Awaited<ReturnType<typeof api.syncStatus>>;

/** Whole accounts (servers, passwords) between computers, sealed with the sync password; the user picks which to add. */
function SyncVault({ st, setSt, guard }: { st: SyncSt; setSt: (s: SyncSt) => void; guard: Guard }) {
  const [editing, setEditing] = useState(false);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [show, setShow] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const v = st.vault;

  const savePassword = async (password: string | null, ok: string) => {
    setBusy(true);
    const r = await guard(api.syncSetPassword(password), ok);
    setBusy(false);
    if (r) {
      setSt(r);
      setEditing(false);
      setPw('');
      setPw2('');
    }
  };
  const add = async () => {
    setBusy(true);
    const r = await guard(api.syncAddAccounts([...picked]));
    setBusy(false);
    if (!r) return;
    setSt(r.status);
    setPicked(new Set());
    if (r.failed.length) alert(['Nepodařilo se přidat:', ...r.failed.map((f) => `${f.email}: ${f.error}`)].join('\n'));
  };
  const toggle = (email: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(email)) n.delete(email);
      else n.add(email);
      return n;
    });

  return (
    <>
      <h3>Účty mezi počítači</h3>
      {v.password && !editing ? (
        <>
          <p className="muted small">
            Tento počítač sdílí své účty včetně serverů a hesel, zašifrované heslem synchronizace (AES-256, klíč ze scrypt). Bez hesla je ve složce nikdo nepřečte.
          </p>
          <p className="small">
            Kód hesla: <strong className="mono">{v.passwordCode}</strong> <span className="muted">– na ostatních počítačích musí být stejný.</span>
          </p>
          <div className="actions wrap left">
            <button disabled={busy} onClick={() => setEditing(true)}>
              Změnit heslo…
            </button>
            <button className="danger" disabled={busy} onClick={() => confirm('Přestat sdílet účty? Zašifrované účty tohoto počítače zmizí ze sdílené složky; přidané účty na ostatních počítačích zůstanou.') && void savePassword(null, 'Účty se už nesdílí')}>
              Přestat sdílet účty
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">
            {v.password
              ? 'Nové heslo nastav stejně i na ostatních počítačích.'
              : 'Nastav heslo synchronizace (stejné na všech počítačích) a účty se i s hesly a servery zašifrovaně přenesou. Na druhém počítači si vybereš, které přidat.'}
          </p>
          <div className="grid2">
            <label className="field">
              <span>Heslo synchronizace</span>
              <input type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            </label>
            <label className="field">
              <span>Znovu</span>
              <input type={show ? 'text' : 'password'} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Zobrazit heslo
          </label>
          <p className="hint">Pozor na rozložení klávesnice: česká a anglická mají prohozené Y a Z a jinak čísla a znaky v horní řadě.</p>
          <div className="actions wrap left">
            <button className="primary" disabled={busy || pw.length < 8 || pw !== pw2} onClick={() => void savePassword(pw, 'Heslo nastaveno, účty se sdílí zašifrované')}>
              {pw && pw.length < 8 ? 'Aspoň 8 znaků' : pw2 && pw !== pw2 ? 'Hesla se liší' : 'Nastavit heslo'}
            </button>
            {editing && (
              <button disabled={busy} onClick={() => setEditing(false)}>
                Zrušit
              </button>
            )}
          </div>
        </>
      )}
      {v.locked.length > 0 && (
        <p className="hint">
          Účty z {v.locked.length === 1 ? 'počítače' : 'počítačů'} <strong>{v.locked.join(', ')}</strong> nejdou otevřít –{' '}
          {v.password
            ? `heslo synchronizace je tam jiné. Porovnej kód hesla (tady ${v.passwordCode}) a nastav heslo znovu tam, kde se liší.`
            : 'nastav tu stejné heslo synchronizace jako tam.'}
        </p>
      )}
      {v.offered.length > 0 && (
        <>
          <p className="muted small">Na ostatních počítačích jsou účty, které tu nemáš. Vyber, které chceš přidat:</p>
          <ul className="sync-devices">
            {v.offered.map((o) => (
              <li key={o.email}>
                <label>
                  <input type="checkbox" checked={picked.has(o.email)} onChange={() => toggle(o.email)} /> <strong>{o.email}</strong>
                  {o.name !== o.email && <> ({o.name})</>} <span className="muted small">{o.imapHost} · z počítače {o.deviceName}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="actions wrap left">
            <button className="primary" disabled={busy || picked.size === 0} onClick={() => void add()}>
              {busy ? 'Přidávám…' : picked.size ? `Přidat vybrané (${picked.size})` : 'Přidat vybrané'}
            </button>
          </div>
        </>
      )}
    </>
  );
}

/** Habit log: what the user does with inbox mail, from which rules are suggested. Local only. */
/** Pictures of senders: automatic company logos on/off, forget the found ones. */
/** Keys for every action: add, remove, back to the default. Saved at once and shared with other computers. */
function ShortcutsCard({ guard }: { guard: Guard }) {
  const bindings = useShortcuts();
  const eff = effective(bindings);
  const [capture, setCapture] = useState<string | null>(null);

  const save = (next: Record<string, string[]>) => {
    // Only what differs from the defaults is stored, so a later change of a default still reaches the user.
    const changed: Record<string, string[]> = {};
    for (const a of ACTIONS) {
      const keys = next[a.id] ?? a.defaults;
      if (keys.map(normCombo).join('|') !== a.defaults.map(normCombo).join('|')) changed[a.id] = keys.map(normCombo);
    }
    void guard(api.setShortcuts(changed), 'Zkratky uloženy');
  };

  useEffect(() => {
    if (!capture) return;
    const action = ACTIONS.find((a) => a.id === capture)!;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setCapture(null);
      const combo = comboOf(e);
      if (!combo) return; // a modifier alone: wait for the key
      setCapture(null);
      if (eff[action.id]!.includes(combo)) return;
      const next = { ...eff };
      const owner = ACTIONS.find((a) => a.id !== action.id && a.scope === action.scope && next[a.id]!.includes(combo));
      if (owner) {
        if (!confirm(`Zkratka ${comboLabel(combo)} už patří akci „${owner.label}“. Přesunout ji na „${action.label}“?`)) return;
        next[owner.id] = next[owner.id]!.filter((k) => k !== combo);
      }
      next[action.id] = [...next[action.id]!, combo];
      save(next);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  const anyChanged = Object.keys(bindings).length > 0;
  return (
    <Chapter
      id="shortcuts"
      title="Klávesové zkratky"
      extra={
        anyChanged && <button onClick={() => confirm('Vrátit všechny zkratky na výchozí?') && void guard(api.setShortcuts({}), 'Zkratky vráceny na výchozí')}>Obnovit výchozí</button>
      }
    >
      <table className="shortcuts">
        <tbody>
          {groups.map((g) => [
            <tr key={g} className="sc-group">
              <th colSpan={3}>{g}</th>
            </tr>,
            ...ACTIONS.filter((a) => a.group === g).map((a) => {
              const keys = eff[a.id]!;
              const custom = !!bindings[a.id];
              return (
                <tr key={a.id}>
                  <td className="sc-label">
                    {a.label}
                    {a.scope === 'compose' && <span className="muted small"> · při psaní</span>}
                  </td>
                  <td className="sc-keys">
                    {keys.map((k) => (
                      <span key={k} className="kbd">
                        {comboLabel(k)}
                        <button className="icon" aria-label={`Odebrat ${comboLabel(k)}`} onClick={() => save({ ...eff, [a.id]: keys.filter((x) => x !== k) })}>
                          ×
                        </button>
                      </span>
                    ))}
                    {!keys.length && <span className="muted small">bez zkratky</span>}
                    <button className={`link sc-add ${capture === a.id ? 'on' : ''}`} onClick={() => setCapture(capture === a.id ? null : a.id)}>
                      {capture === a.id ? 'Stiskni klávesy… (Esc zruší)' : '+ Přidat'}
                    </button>
                  </td>
                  <td className="sc-reset">
                    {custom && (
                      <button className="link" title={`Výchozí: ${a.defaults.map(comboLabel).join(', ')}`} onClick={() => save({ ...eff, [a.id]: a.defaults })}>
                        Výchozí
                      </button>
                    )}
                  </td>
                </tr>
              );
            }),
          ])}
        </tbody>
      </table>
      <p className="hint">
        Zkratky bez Ctrl a Alt fungují, jen když nepíšeš do pole. Esc vždy zavírá okna a ruší výběr. Zkratky se sdílejí s ostatními počítači, pokud máš zapnuté sdílení
        nastavení.
      </p>
    </Chapter>
  );
}

function AvatarsCard({ guard }: { guard: Guard }) {
  const [s, setS] = useState<{ autoLogos: boolean } | null>(null);
  useEffect(() => void api.avatarSettings().then(setS), []);
  if (!s) return null;
  return (
    <Chapter id="avatars" title="Obrázky odesílatelů">
      <label className="check">
        <input
          type="checkbox"
          checked={s.autoLogos}
          onChange={async (e) => {
            const r = await guard(api.avatarSettings({ autoLogos: e.target.checked }), 'Uloženo');
            if (r) setS(r);
            void api.clearLogos();
          }}
        />
        Hledat loga firem automaticky
      </label>
      <p className="hint">
        Logo se hledá jen na doméně odesílatele: nejdřív logo, které firma zveřejňuje pro e-maily (BIMI), potom ikona jejího webu. Žádná jiná služba se nekontaktuje;
        u veřejné pošty (gmail.com, seznam.cz…) se nehledá. Vlastní obrázek nastavíš kliknutím na kolečko u odesílatele v otevřené zprávě – pro adresu, nebo pro celou
        doménu; vlastní obrázky se sdílejí i s ostatními počítači.
      </p>
      <div className="actions wrap">
        <button onClick={async () => void guard(api.clearLogos(), 'Nalezená loga zapomenuta, při dalším zobrazení se hledají znovu')}>Hledat loga znovu</button>
      </div>
    </Chapter>
  );
}

function HabitsCard({ guard }: { guard: Guard }) {
  const [st, setSt] = useState<Awaited<ReturnType<typeof api.habitStats>> | null>(null);
  const load = () => void api.habitStats().then(setSt);
  useEffect(load, []);
  if (!st) return null;
  const set = async (patch: { enabled?: boolean; retentionDays?: number }) => {
    if (await guard(api.habitSettings(patch), 'Uloženo')) load();
  };
  return (
    <Chapter id="habits" title="Návrhy pravidel z tvých akcí">
      <label className="check">
        <input type="checkbox" checked={st.settings.enabled} onChange={(e) => void set({ enabled: e.target.checked })} />
        Všímat si, co dělám se zprávami v Doručených (přesun, smazání, hvězdička), a navrhovat podle toho pravidla
      </label>
      <label className="field">
        <span>Pamatovat si akce</span>
        <select className="inline" value={st.settings.retentionDays} onChange={(e) => void set({ retentionDays: Number(e.target.value) })}>
          {[30, 90, 180, 365].map((d) => (
            <option key={d} value={d}>
              {d} dní
            </option>
          ))}
        </select>
      </label>
      <p className="hint">
        Deník zůstává jen v tomto počítači a nikam se neposílá. Návrhy najdeš v Pokyny a pravidla → Pravidla pošty; pravidlo vznikne, až když ho potvrdíš.
        {st.actions ? ` Zaznamenáno ${st.actions} akcí od ${new Date(st.since!).toLocaleDateString('cs-CZ')}.` : ' Zatím nic zaznamenáno.'}
      </p>
      <div className="actions wrap">
        <button
          disabled={!st.actions}
          onClick={async () => {
            if (!confirm('Smazat celý deník akcí? Návrhy podle tvých akcí se začnou učit znovu.')) return;
            if ((await guard(api.clearHabits(), 'Deník smazán')) !== undefined) load();
          }}
        >
          Smazat deník
        </button>
        <button disabled={!st.dismissed} onClick={async () => (await guard(api.resetDismissedHabits(), 'Odmítnuté návrhy se zase mohou zobrazit')) !== undefined && load()}>
          Znovu ukazovat odmítnuté návrhy{st.dismissed ? ` (${st.dismissed})` : ''}
        </button>
      </div>
    </Chapter>
  );
}

export function Settings(p: { accounts: AccountView[]; onChanged: () => void; guard: Guard; notify: (t: string) => void }) {
  const [editing, setEditing] = useState<AccountView | 'new' | null>(p.accounts.length ? null : 'new');
  const done = () => {
    setEditing(null);
    p.onChanged();
  };
  return (
    <section className="page">
      <h1>Nastavení</h1>
      <div className="settings-tools">
        <button className="link" onClick={() => CHAPTERS.forEach((c) => openChapter(c, true))}>
          Rozbalit vše
        </button>
        <button className="link" onClick={() => CHAPTERS.forEach((c) => openChapter(c, false))}>
          Sbalit vše
        </button>
      </div>
      <Chapter
        id="accounts"
        title="Účty"
        extra={
          editing === null && (
            <button className="primary" onClick={() => (openChapter('accounts'), setEditing('new'))}>
              + Přidat účet
            </button>
          )
        }
      >
        {!p.accounts.length && editing === null && <p className="muted">Zatím žádný účet.</p>}
        {p.accounts.map((a) => (
          <div key={a.id} className="acc-row">
            <div>
              <strong>{a.name}</strong> <span className="muted">{a.email}</span>
              <div className="muted small">
                {a.imap.host} · AI: {LEVELS.find((l) => l.id === a.aiPolicy.level)?.title}
              </div>
            </div>
            <button onClick={() => setEditing(a)}>Upravit</button>
          </div>
        ))}
      </Chapter>
      {editing && <AccountEditor key={editing === 'new' ? 'new' : editing.id} account={editing === 'new' ? null : editing} onDone={done} guard={p.guard} notifyAdded={p.notify} />}
      <McpCard guard={p.guard} />
      <AppearanceCard />
      <ShortcutsCard guard={p.guard} />
      <SyncCard guard={p.guard} />
      <HabitsCard guard={p.guard} />
      <AvatarsCard guard={p.guard} />
      <AboutCard guard={p.guard} />
    </section>
  );
}
