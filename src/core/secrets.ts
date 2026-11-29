import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Where account passwords live. The Electron app will plug in an OS-keychain (safeStorage) backed store. */
export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  private m = new Map<string, string>();
  async get(k: string) {
    return this.m.get(k);
  }
  async set(k: string, v: string) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
}

/**
 * AES-256-GCM encrypted JSON file. The key sits next to the file, so this protects against casual
 * reading and accidental sharing of the database, not against someone with access to the data dir.
 * Good enough for the headless/CLI mode; the desktop app replaces it with OS-level encryption.
 */
export class FileSecretStore implements SecretStore {
  private file: string;
  private keyFile: string;
  private cache: Record<string, string> | null = null;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'secrets.enc');
    this.keyFile = join(dataDir, 'secrets.key');
  }

  private key(): Buffer {
    if (!existsSync(this.keyFile)) {
      mkdirSync(dirname(this.keyFile), { recursive: true });
      writeFileSync(this.keyFile, randomBytes(32).toString('base64'), { mode: 0o600 });
    }
    return Buffer.from(readFileSync(this.keyFile, 'utf8').trim(), 'base64');
  }

  private load(): Record<string, string> {
    if (this.cache) return this.cache;
    if (!existsSync(this.file)) return (this.cache = {});
    const raw = readFileSync(this.file);
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const d = createDecipheriv('aes-256-gcm', this.key(), iv);
    d.setAuthTag(tag);
    const plain = Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    return (this.cache = JSON.parse(plain) as Record<string, string>);
  }

  private save(data: Record<string, string>): void {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), enc]), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.cache = data;
  }

  async get(k: string) {
    return this.load()[k];
  }
  async set(k: string, v: string) {
    this.save({ ...this.load(), [k]: v });
  }
  async delete(k: string) {
    const d = { ...this.load() };
    delete d[k];
    this.save(d);
  }
}

export const secretKey = (accountId: string, kind: 'imap' | 'smtp') => `account:${accountId}:${kind}`;
