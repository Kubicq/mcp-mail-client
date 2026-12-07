import { useState } from 'react';
import { tagStyle, visibleTags } from './Tag.js';

/** On every selected message, on some of them, or on none. */
type State = 'all' | 'some' | 'none';

/** A tag name as typed (the core encodes spaces and diacritics for the server); a leading $ or \ would make it a system flag. */
export const cleanTagName = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/^[\\$]+/, '');

/**
 * Add or remove tags on messages by hand: every known tag is a chip to switch on or off, and a new
 * one can be typed in. `keywords`: the current keywords of each message being edited.
 */
export function TagDialog(p: {
  keywords: string[][];
  known: string[];
  onApply: (change: { addKeywords?: string[]; removeKeywords?: string[] }) => Promise<unknown>;
  onClose: () => void;
}) {
  const count = (t: string) => p.keywords.filter((k) => k.some((x) => x.toLowerCase() === t.toLowerCase())).length;
  const initial = (t: string): State => (count(t) === 0 ? 'none' : count(t) === p.keywords.length ? 'all' : 'some');
  const onMessages = p.keywords.flatMap(visibleTags);
  const [names, setNames] = useState(() => {
    const all = [...p.known, ...onMessages];
    return all.filter((t, i) => all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i).sort((a, b) => a.localeCompare(b, 'cs'));
  });
  const [state, setState] = useState<Record<string, State>>(() => Object.fromEntries(names.map((t) => [t, initial(t)])));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const toggle = (t: string) => setState((s) => ({ ...s, [t]: s[t] === 'all' ? 'none' : 'all' }));
  const addNew = () => {
    const t = cleanTagName(text);
    if (!t) return;
    const existing = names.find((x) => x.toLowerCase() === t.toLowerCase());
    if (!existing) setNames((n) => [...n, t]);
    setState((s) => ({ ...s, [existing ?? t]: 'all' }));
    setText('');
  };
  const apply = async () => {
    const pending = cleanTagName(text);
    const st = pending && !names.some((x) => x.toLowerCase() === pending.toLowerCase()) ? { ...state, [pending]: 'all' as State } : state;
    const add = Object.keys(st).filter((t) => st[t] === 'all' && initial(t) !== 'all');
    const remove = Object.keys(st).filter((t) => st[t] === 'none' && initial(t) !== 'none');
    if (!add.length && !remove.length) return p.onClose();
    setBusy(true);
    const r = await p.onApply({ addKeywords: add.length ? add : undefined, removeKeywords: remove.length ? remove : undefined });
    setBusy(false);
    if (r !== undefined) p.onClose();
  };

  const n = p.keywords.length;
  return (
    <div className="compose-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dialog tag-dialog" role="dialog" aria-label="Štítky">
        <header className="card-head">
          <strong>{n > 1 ? `Štítky – ${n} zpráv` : 'Štítky zprávy'}</strong>
          <button className="icon" onClick={p.onClose} aria-label="Zavřít">
            ×
          </button>
        </header>
        {names.length > 0 ? (
          <div className="tag-pick">
            {names.map((t) => (
              <button
                key={t}
                className={`tag colored pick ${state[t]}`}
                style={tagStyle(t)}
                aria-pressed={state[t] === 'all' ? true : state[t] === 'some' ? 'mixed' : false}
                title={state[t] === 'some' ? 'Jen u některých zpráv; kliknutím přidáš všem' : undefined}
                onClick={() => toggle(t)}
              >
                {state[t] === 'all' ? '✓ ' : state[t] === 'some' ? '– ' : ''}
                {t}
              </button>
            ))}
          </div>
        ) : (
          <p className="muted">Zatím nemáš žádné štítky. Napiš název prvního.</p>
        )}
        <div className="tag-new">
          <input
            autoFocus
            value={text}
            placeholder="Nový štítek"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (text.trim()) addNew();
                else void apply();
              }
              if (e.key === 'Escape') p.onClose();
            }}
          />
          <button disabled={!cleanTagName(text)} onClick={addNew}>
            Přidat
          </button>
        </div>
        <div className="actions">
          <button className="primary" disabled={busy} onClick={apply}>
            {busy ? 'Ukládám…' : 'Uložit'}
          </button>
          <button onClick={p.onClose}>Zrušit</button>
        </div>
      </div>
    </div>
  );
}
