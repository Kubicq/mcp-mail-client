import { safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FileSecretStore, type SecretStore } from '../core/secrets.js';

/**
 * Passwords encrypted with the OS (DPAPI on Windows) via Electron safeStorage. Secrets created by the
 * CLI (FileSecretStore) are migrated on first read.
 */
export class SafeStorageSecretStore implements SecretStore {
  private file: string;
  private legacy: FileSecretStore;
  private cache: Record<string, string> | null = null;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'secrets.safe.json');
    this.legacy = new FileSecretStore(dataDir);
  }

  private load(): Record<string, string> {
    if (this.cache) return this.cache;
    this.cache = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>) : {};
    return this.cache;
  }

  private save(d: Record<string, string>) {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.cache = d;
  }

  async get(key: string): Promise<string | undefined> {
    const enc = this.load()[key];
    if (enc) {
      const r = await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'));
      if (r.shouldReEncrypt) await this.set(key, r.result);
      return r.result;
    }
    const old = await this.legacy.get(key).catch(() => undefined);
    if (old) await this.set(key, old);
    return old;
  }

  async set(key: string, value: string): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('OS encryption (safeStorage) is not available');
    const enc = await safeStorage.encryptStringAsync(value);
    this.save({ ...this.load(), [key]: enc.toString('base64') });
  }

  async delete(key: string): Promise<void> {
    const d = { ...this.load() };
    delete d[key];
    this.save(d);
    await this.legacy.delete(key).catch(() => undefined);
  }
}
