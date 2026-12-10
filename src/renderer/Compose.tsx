import { useEffect, useRef, useState } from 'react';
import { PaperclipIcon } from './icons.js';
import { api, type AccountView, type SendInput } from './api.js';
import { joinAddresses, parseAddresses } from './util.js';
import { comboOf, keymap, useShortcuts } from './shortcuts.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;
type Attachment = NonNullable<SendInput['attachments']>[number];

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };

/** Files pasted from the clipboard (a screenshot, a copied picture or file) as attachments. */
async function pastedFiles(data: DataTransfer): Promise<Attachment[]> {
  const files = [...data.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter((f): f is File => !!f);
  const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
  return Promise.all(
    files.map(async (f, i) => {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let j = 0; j < buf.length; j += 0x8000) bin += String.fromCharCode(...buf.subarray(j, j + 0x8000));
      const type = f.type || 'application/octet-stream';
      // A screenshot comes as "image.png": give it a name that tells pastes apart.
      const generic = !f.name || /^image\.\w+$/i.test(f.name);
      const filename = generic ? `obrazek-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${EXT[type] ?? 'bin'}` : f.name;
      return { filename, contentType: type, content: btoa(bin), encoding: 'base64' as const };
    }),
  );
}

/** Small preview of a pasted (or otherwise in-memory) picture attachment. */
const thumb = (f: Attachment) =>
  f.contentType?.startsWith('image/') && typeof f.content === 'string' && f.encoding === 'base64' ? `data:${f.contentType};base64,${f.content}` : null;

/** Address input with suggestions from the contact history. */
function AddressField({ label, value, onChange, autoFocus }: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const [sugg, setSugg] = useState<{ address: string; name: string }[]>([]);
  const last = value.split(/[,;]\s*/).pop()?.trim() ?? '';
  useEffect(() => {
    if (last.length < 2) return setSugg([]);
    const t = setTimeout(async () => setSugg((await api.contacts(last)).filter((c) => !value.includes(c.address))), 150);
    return () => clearTimeout(t);
  }, [last]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (c: { address: string; name: string }) => {
    const parts = value.split(/[,;]\s*/);
    parts[parts.length - 1] = c.name ? `${c.name} <${c.address}>` : c.address;
    onChange(`${parts.join(', ')}, `);
    setSugg([]);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <div className="field-wrap">
        <input value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onKeyDown={(e) => e.key === 'Tab' && sugg[0] && last && (e.preventDefault(), pick(sugg[0]))} />
        {sugg.length > 0 && (
          <div className="suggest">
            {sugg.map((c) => (
              <button key={c.address} type="button" onMouseDown={(e) => (e.preventDefault(), pick(c))}>
                {c.name} <span className="muted">{c.address}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </label>
  );
}

export function Compose(p: {
  initial: SendInput;
  /** Editing this saved draft: it is deleted once the message is sent or saved again. */
  replacesDraftId?: number;
  accounts: AccountView[];
  onClose: () => void;
  onSent: (text: string) => void;
  guard: Guard;
}) {
  const [accountId, setAccountId] = useState(p.initial.accountId);
  const [to, setTo] = useState(joinAddresses(p.initial.to));
  const [cc, setCc] = useState(joinAddresses(p.initial.cc));
  const [bcc, setBcc] = useState(joinAddresses(p.initial.bcc));
  const [showCc, setShowCc] = useState(!!(p.initial.cc?.length || p.initial.bcc?.length));
  const [subject, setSubject] = useState(p.initial.subject);
  const [text, setText] = useState(p.initial.text ?? '');
  const [files, setFiles] = useState<NonNullable<SendInput['attachments']>>(p.initial.attachments ?? []);
  const [readReceipt, setReadReceipt] = useState(!!p.initial.requestReadReceipt);
  const [deliveryReceipt, setDeliveryReceipt] = useState(!!p.initial.requestDeliveryReceipt);
  const [busy, setBusy] = useState(false);
  const keys = keymap(useShortcuts(), 'compose');
  const body = useRef<HTMLTextAreaElement>(null);
  const isReply = !!p.initial.replyToMessageId;

  useEffect(() => {
    if (isReply || p.replacesDraftId) {
      body.current?.focus();
      body.current?.setSelectionRange(0, 0);
    }
  }, [isReply]); // eslint-disable-line react-hooks/exhaustive-deps

  const input = (): SendInput => ({
    ...p.initial,
    accountId,
    to: parseAddresses(to),
    cc: parseAddresses(cc),
    bcc: parseAddresses(bcc),
    subject,
    text,
    html: undefined,
    attachments: files,
    requestReadReceipt: readReceipt,
    requestDeliveryReceipt: deliveryReceipt,
  });

  const send = async () => {
    const i = input();
    if (!i.to.length && !i.cc?.length && !i.bcc?.length) return alert('Zadejte alespoň jednoho příjemce.');
    if (!subject.trim() && !confirm('Odeslat bez předmětu?')) return;
    setBusy(true);
    const r = await p.guard(api.send(i, p.replacesDraftId));
    setBusy(false);
    if (r) p.onSent(r.status === 'sent' ? 'Odesláno' : 'Čeká na schválení');
  };

  const draft = async () => {
    setBusy(true);
    const r = await p.guard(api.saveDraft(input(), p.replacesDraftId));
    setBusy(false);
    if (r) p.onSent('Uloženo do konceptů');
  };

  const close = () => {
    if ((text.trim() && text !== p.initial.text) || files.length > (p.initial.attachments?.length ?? 0)) {
      if (!confirm('Zahodit rozepsanou zprávu?')) return;
    }
    p.onClose();
  };

  return (
    <div className="compose-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="compose"
        role="dialog"
        aria-label="Nová zpráva"
        onPaste={(e) => {
          // Pictures and files from the clipboard become attachments; plain text pastes as usual.
          if (![...e.clipboardData.items].some((i) => i.kind === 'file')) return;
          e.preventDefault();
          void pastedFiles(e.clipboardData).then((add) => add.length && setFiles((cur) => [...cur, ...add]));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') return close();
          const combo = comboOf(e.nativeEvent);
          const id = combo ? keys.get(combo) : undefined;
          if (id === 'send' || id === 'saveDraft') {
            e.preventDefault();
            if (!busy) void (id === 'send' ? send() : draft());
          }
        }}
      >
        <header>
          <strong>{p.replacesDraftId ? 'Úprava konceptu' : isReply ? 'Odpověď' : subject.startsWith('Fwd:') ? 'Přeposlat' : 'Nová zpráva'}</strong>
          <button className="icon" onClick={close} aria-label="Zavřít">
            ×
          </button>
        </header>
        <label className="field">
          <span>Od</span>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {p.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName ? `${a.displayName} <${a.email}>` : a.email}
              </option>
            ))}
          </select>
        </label>
        <AddressField label="Komu" value={to} onChange={setTo} autoFocus={!isReply} />
        {showCc ? (
          <>
            <AddressField label="Kopie" value={cc} onChange={setCc} />
            <AddressField label="Skrytá" value={bcc} onChange={setBcc} />
          </>
        ) : (
          <button className="link cc-toggle" onClick={() => setShowCc(true)}>
            Kopie / Skrytá
          </button>
        )}
        <label className="field">
          <span>Předmět</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <textarea ref={body} className="compose-body" value={text} onChange={(e) => setText(e.target.value)} placeholder="Text zprávy… (podpis se připojí automaticky)" />
        {files.length > 0 && (
          <div className="attachments">
            {files.map((f, i) => (
              <span key={i} className="att">
                {thumb(f) ? <img className="att-thumb" src={thumb(f)!} alt="" /> : <PaperclipIcon />} {f.filename}
                <button className="icon" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Odebrat">
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <footer>
          <button className="primary" disabled={busy} onClick={send} title={[...keys].filter(([, a]) => a === 'send').map(([k]) => k).join(', ')}>
            {busy ? 'Odesílám…' : 'Odeslat'}
          </button>
          <button disabled={busy} onClick={draft}>
            Uložit koncept
          </button>
          <button onClick={async () => setFiles([...files, ...(await api.pickFiles())])}><PaperclipIcon /> Příloha</button>
          <label className="receipt" title="Požádá poštovní program příjemce o potvrzení, že zprávu otevřel. Příjemce ho může odmítnout.">
            <input type="checkbox" checked={readReceipt} onChange={(e) => setReadReceipt(e.target.checked)} /> Potvrzení o přečtení
          </label>
          <label className="receipt" title="Požádá poštovní server příjemce o potvrzení doručení (DSN). Funguje jen u serverů, které to podporují.">
            <input type="checkbox" checked={deliveryReceipt} onChange={(e) => setDeliveryReceipt(e.target.checked)} /> Potvrzení o doručení
          </label>
          <span className="grow" />
          <button className="link" onClick={close}>
            Zahodit
          </button>
        </footer>
      </div>
    </div>
  );
}
