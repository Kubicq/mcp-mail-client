import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FileSecretStore, type SecretStore } from './secrets.js';

/**
 * Reads and writes the passwords the desktop app keeps with Electron safeStorage (secrets.safe.json),
 * without Electron. Used when the core runs outside the app (`emailapp mcp` / `serve` while the app is
 * not running): before, that process only looked in secrets.enc and found no passwords.
 *
 * Electron on Windows (Chromium OSCrypt): "Local State" holds os_crypt.encrypted_key = "DPAPI" + the
 * AES-256 key protected with DPAPI for the current Windows user; each secret is
 * "v10" + 12-byte nonce + AES-256-GCM ciphertext + 16-byte tag, base64 in secrets.safe.json.
 * DPAPI ties the key to this Windows user on this computer, so copying the data dir to another
 * computer does not carry the passwords over: enter them again in the app there.
 */
export class WindowsSafeStorageSecretStore implements SecretStore {
  private file: string;
  private localState: string;
  private legacy: FileSecretStore;
  private key: Promise<Buffer> | null = null;
  private unprotect: (blob: Buffer) => Promise<Buffer>;

  constructor(dataDir: string, opts: { unprotect?: (blob: Buffer) => Promise<Buffer> } = {}) {
    this.file = join(dataDir, 'secrets.safe.json');
    this.localState = join(dataDir, 'Local State');
    this.legacy = new FileSecretStore(dataDir);
    this.unprotect = opts.unprotect ?? dpapiUnprotect;
  }

  /** Is there an Electron safeStorage key in this data dir (the desktop app has run here)? */
  static available(dataDir: string): boolean {
    return process.platform === 'win32' && !!readEncryptedKey(join(dataDir, 'Local State'));
  }

  private aesKey(): Promise<Buffer> {
    this.key ??= (async () => {
      const enc = readEncryptedKey(this.localState);
      if (!enc) throw new Error('No safeStorage key in "Local State"');
      const key = await this.unprotect(enc);
      if (key.length !== 32) throw new Error('Unexpected safeStorage key length');
      return key;
    })();
    // A failed attempt (e.g. PowerShell missing) is retried next time instead of being cached.
    this.key.catch(() => (this.key = null));
    return this.key;
  }

  // Read the file every time: the desktop app may have changed it since.
  private load(): Record<string, string> {
    return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>) : {};
  }

  private save(d: Record<string, string>) {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(d, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  async get(key: string): Promise<string | undefined> {
    const enc = this.load()[key];
    if (enc) return decryptV10(Buffer.from(enc, 'base64'), await this.aesKey());
    // Passwords saved by the CLI before the app ever ran.
    return this.legacy.get(key).catch(() => undefined);
  }

  async set(key: string, value: string): Promise<void> {
    const enc = encryptV10(value, await this.aesKey());
    this.save({ ...this.load(), [key]: enc.toString('base64') });
  }

  async delete(key: string): Promise<void> {
    const d = this.load();
    if (key in d) {
      delete d[key];
      this.save(d);
    }
    await this.legacy.delete(key).catch(() => undefined);
  }
}

/** The secret store for a core running in this data dir without Electron. */
export function defaultSecretStore(dataDir: string): SecretStore {
  return WindowsSafeStorageSecretStore.available(dataDir) ? new WindowsSafeStorageSecretStore(dataDir) : new FileSecretStore(dataDir);
}

function readEncryptedKey(localState: string): Buffer | null {
  try {
    const ls = JSON.parse(readFileSync(localState, 'utf8')) as { os_crypt?: { encrypted_key?: string } };
    const raw = Buffer.from(ls.os_crypt?.encrypted_key ?? '', 'base64');
    return raw.subarray(0, 5).toString('latin1') === 'DPAPI' ? raw.subarray(5) : null;
  } catch {
    return null;
  }
}

export function decryptV10(data: Buffer, key: Buffer): string {
  if (data.subarray(0, 3).toString('latin1') !== 'v10') throw new Error('Unsupported safeStorage secret format');
  const nonce = data.subarray(3, 15);
  const tag = data.subarray(data.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data.subarray(15, data.length - 16)), d.final()]).toString('utf8');
}

export function encryptV10(value: string, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  const enc = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from('v10', 'latin1'), nonce, enc, c.getAuthTag()]);
}

/** DPAPI CryptUnprotectData for the current user, through Windows PowerShell (no native module). */
function dpapiUnprotect(blob: Buffer): Promise<Buffer> {
  const script =
    "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))";
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) =>
      code === 0 && out.trim() ? resolve(Buffer.from(out.trim(), 'base64')) : reject(new Error(`DPAPI unprotect failed: ${err.trim() || `exit ${code}`}`)),
    );
    p.stdin.end(blob.toString('base64'));
  });
}
