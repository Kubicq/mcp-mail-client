import { useEffect, useRef, useState } from 'react';
import { api, onChat, type ChatEvent, type ProviderInfo } from './api.js';

const CHAT_ID = 'main';

interface Item {
  role: 'user' | 'ai';
  text: string;
  tools: string[];
  error?: string;
  pending?: boolean;
}

/** What the AI is doing, in words, for each mail tool it calls. */
const TOOL_LABEL: Record<string, string> = {
  list_accounts: 'zjišťuje účty',
  list_folders: 'prochází složky',
  inbox_overview: 'dělá přehled schránky',
  search_messages: 'hledá ve zprávách',
  get_message: 'čte zprávu',
  get_thread: 'čte vlákno',
  get_attachment: 'čte přílohu',
  find_threads: 'hledá konverzace',
  search_contacts: 'hledá kontakty',
  update_flags: 'mění příznaky a štítky',
  move_messages: 'přesouvá zprávy',
  bulk_action: 'chystá hromadnou akci',
  delete_permanently: 'maže zprávy',
  create_folder: 'vytváří složku',
  rename_folder: 'přejmenovává složku',
  delete_folder: 'maže složku',
  preview_reply: 'připravuje odpověď',
  create_draft: 'ukládá koncept',
  send_message: 'odesílá zprávu',
  annotate: 'ukládá poznámku',
  list_annotations: 'čte poznámky',
  get_changes: 'zjišťuje změny',
  wait_for_changes: 'čeká na změny',
  sync_now: 'synchronizuje poštu',
  get_audit_log: 'čte historii akcí',
  undo: 'vrací akci zpět',
  list_approvals: 'čte frontu schválení',
  get_approval: 'kontroluje schválení',
  cancel_approval: 'ruší schválení',
};

export function ChatPanel(p: { open: boolean; onClose: () => void; context: { messageId?: number; subject?: string } }) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [provider, setProvider] = useState(() => localStorage.getItem('chatProvider') ?? 'claude');
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState('');
  const [useContext, setUseContext] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const busy = items.at(-1)?.pending ?? false;

  const loadProviders = () => void api.chatProviders().then(setProviders, () => setProviders([]));
  useEffect(loadProviders, []);
  useEffect(() => {
    if (p.open) inputRef.current?.focus();
  }, [p.open]);

  // Stream the answer into the last AI item.
  useEffect(
    () =>
      onChat((e: ChatEvent) => {
        if (e.chatId !== CHAT_ID) return;
        setItems((list) => {
          const last = list.at(-1);
          if (!last || last.role !== 'ai') return list;
          const next = { ...last, tools: [...last.tools] };
          if (e.kind === 'text') next.text += e.text;
          if (e.kind === 'tool') next.tools.push(e.tool);
          if (e.kind === 'done') next.pending = false;
          if (e.kind === 'error') {
            next.pending = false;
            next.error = e.message;
          }
          return [...list.slice(0, -1), next];
        });
      }),
    [],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items]);

  const current = providers?.find((x) => x.id === provider) ?? providers?.find((x) => x.installed) ?? providers?.[0];

  const send = async () => {
    const t = text.trim();
    if (!t || busy || !current?.installed) return;
    setText('');
    setItems((l) => [...l, { role: 'user', text: t, tools: [] }, { role: 'ai', text: '', tools: [], pending: true }]);
    try {
      await api.chatSend(CHAT_ID, current.id, t, useContext ? p.context : {});
    } catch (e) {
      setItems((l) => [...l.slice(0, -1), { role: 'ai', text: '', tools: [], error: (e as Error).message }]);
    }
  };

  const newChat = async () => {
    await api.chatReset(CHAT_ID);
    setItems([]);
    inputRef.current?.focus();
  };

  return (
    <aside className="chat" hidden={!p.open} aria-label="Chat s AI">
      <header className="chat-head">
        <strong>Chat s AI</strong>
        {providers && providers.length > 1 ? (
          <select
            value={current?.id}
            onChange={(e) => {
              setProvider(e.target.value);
              localStorage.setItem('chatProvider', e.target.value);
            }}
            title="AI nástroj, který chat používá"
          >
            {providers.map((x) => (
              <option key={x.id} value={x.id} disabled={!x.installed}>
                {x.label}
                {x.installed ? '' : ' (není nainstalovaný)'}
              </option>
            ))}
          </select>
        ) : (
          current && <span className="muted">{current.label}</span>
        )}
        <span className="grow" />
        <button className="link" onClick={newChat} disabled={!items.length} title="Začít novou konverzaci (AI zapomene tu dosavadní)">
          Nová konverzace
        </button>
        <button className="icon" onClick={p.onClose} title="Zavřít chat" aria-label="Zavřít chat">
          ×
        </button>
      </header>

      <div className="chat-scroll" ref={scrollRef}>
        {providers && current && !current.installed && (
          <div className="chat-empty">
            <p>
              <strong>{current.label} není nainstalovaný.</strong>
            </p>
            <p>{current.installHint}</p>
            <button onClick={loadProviders}>Zkusit znovu</button>
          </div>
        )}
        {current?.installed && !items.length && (
          <div className="chat-empty">
            <p>Zeptejte se na cokoli o své poště, třeba:</p>
            <ul>
              <li>Co důležitého mi přišlo tento týden?</li>
              <li>Najdi poptávky po 3D tisku a označ je štítkem.</li>
              <li>Připrav odpověď na otevřenou zprávu.</li>
            </ul>
            <p className="hint">
              AI běží přes váš {current.label} a jeho předplatné. S poštou pracuje se stejnými oprávněními jako přes MCP; odeslání může čekat na vaše
              schválení.
            </p>
          </div>
        )}
        {items.map((it, i) => (
          <div key={i} className={`chat-msg ${it.role}`}>
            {it.tools.length > 0 && (
              <div className="chat-tools">
                {it.tools.map((t, j) => (
                  <span key={j}>{TOOL_LABEL[t] ?? t}</span>
                ))}
              </div>
            )}
            {it.text && <div className="chat-text">{it.text}</div>}
            {it.pending && !it.text && <div className="chat-text muted">Přemýšlí…</div>}
            {it.error && <div className="chat-error">{it.error}</div>}
          </div>
        ))}
      </div>

      <footer className="chat-input">
        {p.context.messageId && (
          <label className="chat-context" title="AI dostane číslo otevřené zprávy, aby věděla, o které mluvíte">
            <input type="checkbox" checked={useContext} onChange={(e) => setUseContext(e.target.checked)} />
            <span>Otevřená zpráva: {p.context.subject || '(bez předmětu)'}</span>
          </label>
        )}
        <textarea
          ref={inputRef}
          rows={3}
          value={text}
          placeholder={current?.installed ? 'Napište zprávu… (Enter odešle, Shift+Enter nový řádek)' : ''}
          disabled={!current?.installed}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="chat-actions">
          {busy ? (
            <button onClick={() => void api.chatStop(CHAT_ID)} title="Přerušit odpověď">
              Zastavit
            </button>
          ) : (
            <button className="primary" onClick={() => void send()} disabled={!text.trim() || !current?.installed}>
              Odeslat
            </button>
          )}
        </div>
      </footer>
    </aside>
  );
}
