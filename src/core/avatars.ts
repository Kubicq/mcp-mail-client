import type { Database, Row } from './db/database.js';
import { PUBLIC_DOMAINS } from './habits.js';
import { findLogo, type LogoFinder } from './logo-finder.js';

/**
 * Pictures in the circle next to a sender's name instead of initials.
 *
 * - Set by the user for one address or for a whole domain (`addr:<email>`, `domain:<domain>`): shared
 *   with the user's other computers; a removal stays as a `removed` row so it travels too.
 * - Found automatically per domain (`auto:<domain>`): the company's logo (see logo-finder.ts), looked
 *   up in the background the first time a sender from that domain is shown; never for free-mail
 *   domains (gmail.com…). Each computer looks them up itself.
 */

export interface AvatarSettings {
  /** Look up company logos automatically. */
  autoLogos: boolean;
}

export interface SharedAvatar {
  key: string;
  /** data: URL; null = removed */
  image: string | null;
  updatedAt: string;
}

export interface AvatarInfo {
  address: string;
  domain: string;
  /** Own picture set for this address / for its domain. */
  manualAddress: boolean;
  manualDomain: boolean;
  /** Automatic logo of the domain. */
  auto: 'found' | 'none' | 'pending' | 'off' | 'public';
  autoSource: 'bimi' | 'site' | null;
}

const RETRY_NONE_DAYS = 14;
const REFRESH_DAYS = 90;

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).trim().toLowerCase();
const norm = (address: string) => address.trim().toLowerCase();

export class AvatarStore {
  private queue = new Set<string>();
  private running = 0;
  private finder: LogoFinder;
  private notify: (auto: boolean) => void;
  private notifyTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private db: Database,
    opts: { finder?: LogoFinder; onChange?: (auto: boolean) => void } = {},
  ) {
    this.finder = opts.finder ?? findLogo;
    this.notify = opts.onChange ?? (() => undefined);
  }

  close(): void {
    this.closed = true;
    this.queue.clear();
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
  }

  settings(): AvatarSettings {
    const r = this.db.get<Row>(`SELECT value FROM app_settings WHERE key = 'avatars'`);
    try {
      return { autoLogos: true, ...(r ? (JSON.parse(r['value'] as string) as Partial<AvatarSettings>) : {}) };
    } catch {
      return { autoLogos: true };
    }
  }

  updateSettings(patch: Partial<AvatarSettings>): AvatarSettings {
    const next = { ...this.settings(), ...patch };
    this.db.run(`INSERT INTO app_settings (key, value) VALUES ('avatars', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(next)]);
    return next;
  }

  private row(key: string): { image: string | null; source: string; updatedAt: string } | undefined {
    const r = this.db.get<Row>('SELECT image, source, updated_at FROM avatars WHERE key = ?', [key]);
    return r ? { image: (r['image'] as string | null) ?? null, source: r['source'] as string, updatedAt: r['updated_at'] as string } : undefined;
  }

  private put(key: string, image: string | null, source: string, at: string) {
    this.db.run(
      `INSERT INTO avatars (key, image, source, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET image = excluded.image, source = excluded.source, updated_at = excluded.updated_at`,
      [key, image, source, at],
    );
  }

  /** Pictures for these addresses (null = show initials). Missing company logos are looked up in the background. */
  forAddresses(addresses: string[]): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    const auto = this.settings().autoLogos;
    for (const a of new Set(addresses.map(norm).filter((x) => x.includes('@')))) {
      const d = domainOf(a);
      const own = this.row(`addr:${a}`);
      if (own?.image) {
        out[a] = own.image;
        continue;
      }
      const dom = this.row(`domain:${d}`);
      if (dom?.image) {
        out[a] = dom.image;
        continue;
      }
      if (!auto || PUBLIC_DOMAINS.has(d)) {
        out[a] = null;
        continue;
      }
      const found = this.row(`auto:${d}`);
      out[a] = found?.image ?? null;
      if (!found || this.stale(found)) this.lookup(d);
    }
    return out;
  }

  private stale(r: { image: string | null; updatedAt: string }) {
    const days = (Date.now() - Date.parse(r.updatedAt)) / 86400_000;
    return days > (r.image ? REFRESH_DAYS : RETRY_NONE_DAYS);
  }

  info(address: string): AvatarInfo {
    const a = norm(address);
    const d = domainOf(a);
    const auto = this.row(`auto:${d}`);
    // Not looked up yet (an own picture was shown instead): look it up now, so the menu can tell.
    if (!auto && this.settings().autoLogos && !PUBLIC_DOMAINS.has(d)) this.lookup(d);
    return {
      address: a,
      domain: d,
      manualAddress: !!this.row(`addr:${a}`)?.image,
      manualDomain: !!this.row(`domain:${d}`)?.image,
      auto: PUBLIC_DOMAINS.has(d) ? 'public' : !this.settings().autoLogos ? 'off' : this.queue.has(d) ? 'pending' : !auto ? 'pending' : auto.image ? 'found' : 'none',
      autoSource: auto?.image ? (auto.source as 'bimi' | 'site') : null,
    };
  }

  /** The user's own picture for an address or a whole domain; null removes it. */
  setManual(scope: 'address' | 'domain', address: string, image: string | null, at = new Date().toISOString()): void {
    if (image !== null && !/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/.test(image)) throw new Error('Obrázek musí být PNG, JPEG, WebP, GIF nebo SVG');
    if (image && image.length > 300_000) throw new Error('Obrázek je moc velký');
    const a = norm(address);
    const key = scope === 'address' ? `addr:${a}` : `domain:${domainOf(a)}`;
    if (!image && !this.row(key)) return;
    this.put(key, image, image ? 'manual' : 'removed', at);
  }

  /** Look the domain's logo up again now (e.g. after the website changed it). */
  refresh(address: string): void {
    const d = domainOf(norm(address));
    if (PUBLIC_DOMAINS.has(d)) return;
    this.db.run('DELETE FROM avatars WHERE key = ?', [`auto:${d}`]);
    this.lookup(d);
  }

  /** Forget every automatically found logo (they are looked up again when needed). */
  clearAuto(): number {
    return this.db.run(`DELETE FROM avatars WHERE key LIKE 'auto:%'`).changes;
  }

  private lookup(domain: string) {
    if (this.closed || this.queue.has(domain)) return;
    this.queue.add(domain);
    this.pump();
  }

  private pump() {
    while (this.running < 2 && !this.closed) {
      const d = [...this.queue].find((x) => !this.active.has(x));
      if (!d) return;
      this.active.add(d);
      this.running++;
      void this.finder(d)
        .catch(() => null)
        .then((r) => {
          if (this.closed) return;
          this.put(`auto:${d}`, r?.image ?? null, r?.source ?? 'none', new Date().toISOString());
          if (r) this.changed();
        })
        .finally(() => {
          this.running--;
          this.active.delete(d);
          this.queue.delete(d);
          this.pump();
        });
    }
  }
  private active = new Set<string>();

  /** Found logos are announced together (one redraw for a screenful of senders). */
  private changed() {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      if (!this.closed) this.notify(true);
    }, 400);
    this.notifyTimer.unref?.();
  }

  // ------------------------------------------------------------ synchronization

  listManual(): SharedAvatar[] {
    return this.db
      .all(`SELECT key, image, updated_at FROM avatars WHERE source IN ('manual', 'removed')`)
      .map((r) => ({ key: r['key'] as string, image: (r['image'] as string | null) ?? null, updatedAt: r['updated_at'] as string }));
  }

  /** Take pictures set on another computer where they are newer. Returns how many changed. */
  mergeManual(items: SharedAvatar[]): number {
    let n = 0;
    for (const x of items) {
      if (!/^(addr|domain):/.test(x.key)) continue;
      if (x.image !== null && (typeof x.image !== 'string' || !x.image.startsWith('data:image/'))) continue;
      const cur = this.row(x.key);
      if (cur && cur.updatedAt >= x.updatedAt) continue;
      if (!cur && x.image === null) continue;
      if (cur && cur.image === x.image) {
        this.put(x.key, x.image, cur.source, x.updatedAt);
        continue;
      }
      this.put(x.key, x.image, x.image ? 'manual' : 'removed', x.updatedAt);
      n++;
    }
    return n;
  }
}
