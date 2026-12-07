import { useState } from 'react';
import { api } from './api.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

const NEW = '__new_folder__';

/**
 * Where a new top-level folder goes. Some servers keep everything under INBOX ("INBOX.Faktury"):
 * when all other folders do, the new one follows them.
 */
export function newFolderPath(name: string, folders: { path: string; delimiter?: string }[]): string {
  const clean = name.trim();
  const others = folders.filter((f) => f.path.toUpperCase() !== 'INBOX');
  const d = folders.find((f) => f.delimiter)?.delimiter ?? '/';
  const underInbox = others.length > 0 && others.every((f) => f.path.toUpperCase().startsWith(`INBOX${d}`.toUpperCase()));
  return underInbox ? `INBOX${d}${clean}` : clean;
}

/**
 * A folder <select> with "+ Nová složka…" at the end. Choosing it shows a name field; the folder is
 * created on the server of `accountId` and selected right away.
 */
export function FolderSelect(p: {
  accountId: string | null;
  folders: { path: string; delimiter?: string }[];
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  guard: Guard;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // A just-created folder may not be in `options` until the folder list refreshes.
  const [pending, setPending] = useState<string | null>(null);
  const options = pending && !p.options.some((o) => o.value === pending) ? [...p.options, { value: pending, label: pending }] : p.options;

  const create = async () => {
    if (!p.accountId || !name.trim()) return;
    const path = newFolderPath(name, p.folders);
    if (p.folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) {
      p.onChange(p.folders.find((f) => f.path.toLowerCase() === path.toLowerCase())!.path);
      setCreating(false);
      return;
    }
    setBusy(true);
    const r = await p.guard(api.createFolder(p.accountId, path), `Složka ${name.trim()} vytvořena`);
    setBusy(false);
    if (r) {
      setPending(path);
      p.onChange(path);
      setCreating(false);
      setName('');
    }
  };

  if (creating) {
    return (
      <span className="new-folder">
        <input
          autoFocus
          value={name}
          placeholder="Název nové složky"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void create();
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              setCreating(false);
            }
          }}
        />
        <button className="primary" disabled={busy || !name.trim()} onClick={create}>
          {busy ? 'Zakládám…' : 'Vytvořit'}
        </button>
        <button className="link" onClick={() => setCreating(false)}>
          Zrušit
        </button>
      </span>
    );
  }

  return (
    <select value={p.value} onChange={(e) => (e.target.value === NEW ? setCreating(true) : p.onChange(e.target.value))}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      <option value={NEW} disabled={!p.accountId}>
        {p.accountId ? '+ Nová složka…' : '+ Nová složka… (vyberte nejdřív účet)'}
      </option>
    </select>
  );
}

/** Small dialog: name a new folder in an account; calls onCreated with its path. */
export function NewFolderDialog(p: {
  accountId: string;
  folders: { path: string; delimiter?: string }[];
  guard: Guard;
  title?: string;
  onCreated: (path: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (!name.trim()) return;
    const path = newFolderPath(name, p.folders);
    const existing = p.folders.find((f) => f.path.toLowerCase() === path.toLowerCase());
    if (existing) {
      p.onCreated(existing.path);
      p.onClose();
      return;
    }
    setBusy(true);
    const r = await p.guard(api.createFolder(p.accountId, path), `Složka ${name.trim()} vytvořena`);
    setBusy(false);
    if (r) {
      p.onCreated(path);
      p.onClose();
    }
  };
  return (
    <div className="compose-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dialog" role="dialog" aria-label="Nová složka">
        <header className="card-head">
          <strong>{p.title ?? 'Nová složka'}</strong>
          <button className="icon" onClick={p.onClose} aria-label="Zavřít">
            ×
          </button>
        </header>
        <input
          autoFocus
          value={name}
          placeholder="Název složky"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
            if (e.key === 'Escape') p.onClose();
          }}
        />
        <div className="actions">
          <button className="primary" disabled={busy || !name.trim()} onClick={create}>
            {busy ? 'Zakládám…' : 'Vytvořit a přesunout'}
          </button>
          <button onClick={p.onClose}>Zrušit</button>
        </div>
      </div>
    </div>
  );
}

/** Small dialog: rename a folder (it stays where it is, under the same parent folder). */
export function RenameFolderDialog(p: {
  accountId: string;
  folder: { path: string; name: string; delimiter?: string };
  folders: { path: string }[];
  guard: Guard;
  onRenamed: (newPath: string) => void;
  onClose: () => void;
}) {
  const d = p.folder.delimiter ?? '/';
  const parent = p.folder.path.includes(d) ? p.folder.path.slice(0, p.folder.path.lastIndexOf(d) + 1) : '';
  const [name, setName] = useState(p.folder.name);
  const [busy, setBusy] = useState(false);
  const clean = name.trim();
  const newPath = parent + clean;
  const taken = p.folders.some((f) => f.path.toLowerCase() === newPath.toLowerCase() && f.path !== p.folder.path);
  const bad = !clean || clean.includes(d) || taken;
  const rename = async () => {
    if (bad) return;
    if (newPath === p.folder.path) return p.onClose();
    setBusy(true);
    const r = await p.guard(api.renameFolder(p.accountId, p.folder.path, newPath), `Složka přejmenována na ${clean}`);
    setBusy(false);
    if (r) {
      p.onRenamed(newPath);
      p.onClose();
    }
  };
  return (
    <div className="compose-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dialog" role="dialog" aria-label="Přejmenovat složku">
        <header className="card-head">
          <strong>Přejmenovat složku {p.folder.name}</strong>
          <button className="icon" onClick={p.onClose} aria-label="Zavřít">
            ×
          </button>
        </header>
        <input
          autoFocus
          value={name}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void rename();
            if (e.key === 'Escape') p.onClose();
          }}
        />
        {taken && <p className="error-text">Složka s tímto názvem už existuje.</p>}
        {clean.includes(d) && <p className="error-text">Název nesmí obsahovat „{d}“.</p>}
        <div className="actions">
          <button className="primary" disabled={busy || bad} onClick={rename}>
            {busy ? 'Přejmenovávám…' : 'Přejmenovat'}
          </button>
          <button onClick={p.onClose}>Zrušit</button>
        </div>
      </div>
    </div>
  );
}
