import type { Database, Row } from './db/database.js';

/**
 * The user's keyboard shortcuts: for each action changed from its default, the keys bound to it
 * (e.g. { archive: ['e', 'Ctrl+E'] }; an empty list = no key). Actions not listed keep their
 * defaults, which live in the renderer. The whole set travels to the user's other computers
 * (SyncService): the newest change wins, a reset to defaults too.
 */
export interface ShortcutSettings {
  bindings: Record<string, string[]>;
  updatedAt: string;
}

const KEY = 'shortcuts';

const clean = (b: unknown): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (!b || typeof b !== 'object') return out;
  for (const [k, v] of Object.entries(b as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x.trim()))];
  }
  return out;
};

export class ShortcutStore {
  constructor(private db: Database) {}

  get(): ShortcutSettings {
    const r = this.db.get<Row>(`SELECT value FROM app_settings WHERE key = '${KEY}'`);
    try {
      const v = r ? (JSON.parse(r['value'] as string) as Partial<ShortcutSettings>) : {};
      return { bindings: clean(v.bindings), updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '' };
    } catch {
      return { bindings: {}, updatedAt: '' };
    }
  }

  set(bindings: Record<string, string[]>, at = new Date().toISOString()): ShortcutSettings {
    const s = { bindings: clean(bindings), updatedAt: at };
    this.db.run(`INSERT INTO app_settings (key, value) VALUES ('${KEY}', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(s)]);
    return s;
  }

  /** Take the shortcuts of another computer when they are newer. True when something changed here. */
  merge(other: ShortcutSettings | undefined): boolean {
    if (!other?.updatedAt) return false;
    const cur = this.get();
    if (cur.updatedAt >= other.updatedAt) return false;
    const changed = JSON.stringify(cur.bindings) !== JSON.stringify(clean(other.bindings));
    this.set(other.bindings, other.updatedAt);
    return changed;
  }
}
