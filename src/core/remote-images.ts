import type { Database, Row } from './db/database.js';

/**
 * Which messages and senders may load remote images (tracking pixels, banners). Blocked by default;
 * the user allows them for one message or for every message from a sender. Kept by Message-ID and
 * address, so it survives a re-download and travels to the user's other computers (SyncService).
 * A withdrawn permission stays as `allowed: false` so the withdrawal travels too.
 */
export interface RemoteImageEntry {
  /** "sender:<address>" or "message:<Message-ID>" ("local:<id>" for a message without Message-ID: not shared). */
  key: string;
  allowed: boolean;
  updatedAt: string;
}

export interface RemoteImagePermission {
  /** Allowed for this message. */
  message: boolean;
  /** Allowed for every message from this sender. */
  sender: boolean;
}

const KEY = 'remoteImages';

export class RemoteImageStore {
  constructor(private db: Database) {}

  private load(): Record<string, { allowed: boolean; updatedAt: string }> {
    const r = this.db.get<Row>(`SELECT value FROM app_settings WHERE key = '${KEY}'`);
    try {
      return r ? (JSON.parse(r['value'] as string) as Record<string, { allowed: boolean; updatedAt: string }>) : {};
    } catch {
      return {};
    }
  }

  private save(all: Record<string, { allowed: boolean; updatedAt: string }>) {
    this.db.run(`INSERT INTO app_settings (key, value) VALUES ('${KEY}', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(all)]);
  }

  static messageKey(m: { id: number; messageId: string | null }): string {
    return m.messageId ? `message:${m.messageId}` : `local:${m.id}`;
  }

  static senderKey(address: string): string {
    return `sender:${address.trim().toLowerCase()}`;
  }

  permission(m: { id: number; messageId: string | null; from: { address: string } | null }): RemoteImagePermission {
    const all = this.load();
    return {
      message: !!all[RemoteImageStore.messageKey(m)]?.allowed,
      sender: !!(m.from?.address && all[RemoteImageStore.senderKey(m.from.address)]?.allowed),
    };
  }

  set(key: string, allowed: boolean, at = new Date().toISOString()): void {
    const all = this.load();
    all[key] = { allowed, updatedAt: at };
    this.save(all);
  }

  /** Every entry that can be shared with other computers. */
  list(): RemoteImageEntry[] {
    return Object.entries(this.load())
      .filter(([k]) => !k.startsWith('local:'))
      .map(([key, v]) => ({ key, ...v }));
  }

  /** Take entries from another computer where they are newer. Returns how many changed. */
  merge(entries: RemoteImageEntry[]): number {
    const all = this.load();
    let n = 0;
    for (const e of entries) {
      if (e.key.startsWith('local:') || typeof e.allowed !== 'boolean') continue;
      const cur = all[e.key];
      if (cur && cur.updatedAt >= e.updatedAt) continue;
      if (cur && cur.allowed === e.allowed) {
        cur.updatedAt = e.updatedAt;
        continue;
      }
      all[e.key] = { allowed: e.allowed, updatedAt: e.updatedAt };
      n++;
    }
    this.save(all);
    return n;
  }
}
