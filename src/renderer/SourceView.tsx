import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api.js';

/**
 * The raw message (as on the server) with its structure picked out: header names and values,
 * addresses, Message-IDs, encoded words, MIME boundaries, the headers of each part, HTML tags in
 * HTML parts, quoted-printable escapes. Long base64 parts (attachments, pictures) are folded.
 */

type Line =
  | { kind: 'header'; name: string; value: string; cont: string[] }
  | { kind: 'boundary'; text: string; end: boolean }
  | { kind: 'body'; text: string; type: string; enc: string }
  | { kind: 'blank' }
  | { kind: 'base64'; lines: string[]; type: string; name: string };

const param = (v: string, p: string) => new RegExp(`\\b${p}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(v)?.slice(1).find(Boolean) ?? '';

/** Split the source into header fields, boundaries and body lines, part by part. */
export function parseSource(src: string): Line[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out: Line[] = [];
  const boundaries = new Set<string>();
  // headers of the part being read; then its type and transfer encoding apply to its body
  let inHeader = true;
  let fields: { name: string; value: string }[] = [];
  let type = 'text/plain';
  let enc = '7bit';
  let name = '';
  let b64: string[] = [];
  const flush64 = () => {
    if (!b64.length) return;
    if (b64.length > 4) out.push({ kind: 'base64', lines: b64, type, name });
    else for (const t of b64) out.push({ kind: 'body', text: t, type, enc });
    b64 = [];
  };
  for (const raw of lines) {
    const t = raw.trimEnd();
    const bm = /^--(.+?)(--)?$/.exec(t);
    if (bm && boundaries.has(bm[1]!)) {
      flush64();
      out.push({ kind: 'boundary', text: t, end: !!bm[2] });
      inHeader = !bm[2];
      fields = [];
      type = 'text/plain';
      enc = '7bit';
      name = '';
      continue;
    }
    if (inHeader) {
      if (t === '') {
        inHeader = false;
        const ct = fields.find((f) => f.name.toLowerCase() === 'content-type')?.value ?? '';
        type = (ct.split(';')[0] ?? '').trim().toLowerCase() || 'text/plain';
        const bd = param(ct, 'boundary');
        if (bd) boundaries.add(bd);
        enc = (fields.find((f) => f.name.toLowerCase() === 'content-transfer-encoding')?.value ?? '7bit').trim().toLowerCase();
        name = param(fields.find((f) => f.name.toLowerCase() === 'content-disposition')?.value ?? '', 'filename') || param(ct, 'name');
        out.push({ kind: 'blank' });
        continue;
      }
      const prev = out[out.length - 1];
      if (/^[ \t]/.test(raw) && prev?.kind === 'header') {
        prev.cont.push(raw);
        fields[fields.length - 1]!.value += ' ' + raw.trim();
        continue;
      }
      const m = /^([!-9;-~]+):(.*)$/.exec(raw);
      if (m) {
        out.push({ kind: 'header', name: m[1]!, value: m[2]!, cont: [] });
        fields.push({ name: m[1]!, value: m[2]! });
        continue;
      }
    }
    if (enc === 'base64' && t !== '') {
      b64.push(t);
      continue;
    }
    flush64();
    out.push(t === '' ? { kind: 'blank' } : { kind: 'body', text: raw, type, enc });
  }
  flush64();
  return out;
}

// ------------------------------------------------------------------ highlighting

/** Addresses, <Message-IDs>, =?encoded?words?= and quoted strings inside a header value. */
function headerValue(v: string, name: string): ReactNode[] {
  const lower = name.toLowerCase();
  const re = /(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)|(<[^<>\s]+@[^<>\s]+>)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|("(?:[^"\\]|\\.)*")|(\b(?:pass|fail|softfail|neutral|none)\b)/g;
  const out: ReactNode[] = [];
  let last = 0;
  for (let m = re.exec(v); m; m = re.exec(v)) {
    if (m.index > last) out.push(v.slice(last, m.index));
    const [s] = m;
    const auth = m[5] && /authentication-results|received-spf|arc-authentication/.test(lower);
    const cls = m[1] ? 'src-enc' : m[2] ? 'src-id' : m[3] ? 'src-addr' : m[4] ? 'src-str' : auth ? (s === 'pass' ? 'src-pass' : 'src-fail') : null;
    out.push(cls ? (
      <span key={m.index} className={cls} title={m[1] ? decodeWord(s) : undefined}>
        {s}
      </span>
    ) : (
      s
    ));
    last = m.index + s.length;
  }
  if (last < v.length) out.push(v.slice(last));
  return out;
}

/** =?utf-8?B?…?= / =?utf-8?Q?…?= → text (for the tooltip). */
function decodeWord(w: string): string {
  const m = /^=\?([^?]+)\?([bq])\?([^?]*)\?=$/i.exec(w);
  if (!m) return w;
  try {
    const bytes =
      m[2]!.toLowerCase() === 'b'
        ? Uint8Array.from(atob(m[3]!), (c) => c.charCodeAt(0))
        : Uint8Array.from(m[3]!.replace(/_/g, ' ').replace(/=([0-9a-f]{2})|./gi, (s, h: string) => String.fromCharCode(h ? parseInt(h, 16) : s.charCodeAt(0))), (c) => c.charCodeAt(0));
    return new TextDecoder(m[1]!).decode(bytes);
  } catch {
    return w;
  }
}

/** HTML tags, attribute names and values, comments; quoted-printable escapes dimmed. */
function htmlLine(t: string, qp: boolean): ReactNode[] {
  const re = /(<!--.*?(?:-->|$))|(<\/?[A-Za-z][\w:-]*)|(\s[\w:-]+)(?==)|(=(?:"[^"]*"?|'[^']*'?))|(\/?>)|(=[0-9A-F]{2}|=$)/g;
  const out: ReactNode[] = [];
  let last = 0;
  let inTag = false;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const s = m[0];
    if (m[6] && qp) {
      if (m.index > last) out.push(t.slice(last, m.index));
      out.push(
        <span key={m.index} className="src-qp">
          {s}
        </span>,
      );
      last = m.index + s.length;
      continue;
    }
    if ((m[3] || m[4]) && !inTag) continue;
    if (m.index > last) out.push(t.slice(last, m.index));
    if (m[2]) inTag = true;
    if (m[5]) inTag = false;
    const cls = m[1] ? 'src-comment' : m[2] || m[5] ? 'src-tag' : m[3] ? 'src-attr' : m[4] ? 'src-str' : null;
    out.push(
      cls ? (
        <span key={m.index} className={cls}>
          {s}
        </span>
      ) : (
        s
      ),
    );
    last = m.index + s.length;
  }
  if (last < t.length) out.push(t.slice(last));
  return out;
}

function qpLine(t: string): ReactNode[] {
  return t.split(/(=[0-9A-F]{2}|=$)/).map((s, i) =>
    i % 2 ? (
      <span key={i} className="src-qp">
        {s}
      </span>
    ) : (
      s
    ),
  );
}

const fmtKb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

function Base64Block({ b }: { b: Extract<Line, { kind: 'base64' }> }) {
  const [open, setOpen] = useState(false);
  const bytes = Math.round((b.lines.join('').length * 3) / 4);
  return (
    <>
      <span className="src-fold" role="button" tabIndex={0} onClick={() => setOpen(!open)} onKeyDown={(e) => e.key === 'Enter' && setOpen(!open)}>
        {open ? '▾' : '▸'} base64 · {b.type}
        {b.name ? ` · ${b.name}` : ''} · {fmtKb(bytes)} · {b.lines.length} řádků
      </span>
      {'\n'}
      {open && <span className="src-b64">{b.lines.join('\n') + '\n'}</span>}
    </>
  );
}

export function SourceView({ id }: { id: number }) {
  const [src, setSrc] = useState<{ source: string; size: number; truncated: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setSrc(null);
    setErr(null);
    api.messageSource(id).then(setSrc, (e: Error) => setErr(e.message));
  }, [id]);
  const lines = useMemo(() => (src ? parseSource(src.source) : []), [src]);
  if (err) return <p className="muted">Zdroj se nepodařilo načíst: {err}</p>;
  if (!src) return <p className="muted">Načítám zdroj…</p>;
  return (
    <div className="source-view">
      <div className="source-bar">
        <span className="muted small">
          {fmtKb(src.size)}
          {src.truncated ? ' · zobrazen jen začátek' : ''}
        </span>
        <label className="check small">
          <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} /> Zalamovat řádky
        </label>
        <button
          className="chip"
          onClick={() =>
            void navigator.clipboard.writeText(src.source).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? 'Zkopírováno' : 'Kopírovat'}
        </button>
      </div>
      <pre className={`mail-source ${wrap ? 'wrap' : ''}`}>
        {lines.map((l, i) => {
          switch (l.kind) {
            case 'header':
              return (
                <span key={i} className="src-h">
                  <span className="src-name">{l.name}</span>
                  <span className="src-colon">:</span>
                  {headerValue(l.value, l.name)}
                  {l.cont.map((c, j) => (
                    <span key={j}>
                      {'\n'}
                      {headerValue(c, l.name)}
                    </span>
                  ))}
                  {'\n'}
                </span>
              );
            case 'boundary':
              return (
                <span key={i} className={`src-boundary ${l.end ? 'end' : ''}`}>
                  {l.text}
                  {'\n'}
                </span>
              );
            case 'blank':
              return '\n';
            case 'base64':
              return <Base64Block key={i} b={l} />;
            case 'body':
              return (
                <span key={i}>
                  {l.type === 'text/html' ? htmlLine(l.text, l.enc === 'quoted-printable') : l.enc === 'quoted-printable' ? qpLine(l.text) : l.text}
                  {'\n'}
                </span>
              );
          }
        })}
      </pre>
    </div>
  );
}
