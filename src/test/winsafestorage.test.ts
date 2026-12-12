/** Reading the desktop app's safeStorage passwords from a process without Electron (MCP over stdio). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WindowsSafeStorageSecretStore, decryptV10, encryptV10 } from '../core/winSafeStorage.js';
import { FileSecretStore } from '../core/secrets.js';

/** A data dir as the desktop app leaves it; "DPAPI" here is a no-op so the test runs anywhere. */
function appDataDir(key: Buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'winsafe-'));
  const encryptedKey = Buffer.concat([Buffer.from('DPAPI', 'latin1'), key]).toString('base64');
  writeFileSync(join(dir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  return dir;
}

test('v10 format round trip, tampering is detected', () => {
  const key = randomBytes(32);
  const enc = encryptV10('heslo-žluťoučký', key);
  assert.equal(enc.subarray(0, 3).toString(), 'v10');
  assert.equal(decryptV10(enc, key), 'heslo-žluťoučký');
  enc[20]! ^= 1;
  assert.throws(() => decryptV10(enc, key));
});

test('reads what the app saved, writes what the app can read, falls back to the CLI store', async () => {
  const key = randomBytes(32);
  const dir = appDataDir(key);
  try {
    // Saved by the desktop app.
    writeFileSync(join(dir, 'secrets.safe.json'), JSON.stringify({ 'account:a:imap': encryptV10('z-aplikace', key).toString('base64') }));
    // Saved by the CLI before the app ever ran.
    await new FileSecretStore(dir).set('account:b:imap', 'z-cli');

    const s = new WindowsSafeStorageSecretStore(dir, { unprotect: async (b) => b });
    assert.equal(await s.get('account:a:imap'), 'z-aplikace');
    assert.equal(await s.get('account:b:imap'), 'z-cli');
    assert.equal(await s.get('account:c:imap'), undefined);

    await s.set('account:c:imap', 'nove');
    const saved = JSON.parse(readFileSync(join(dir, 'secrets.safe.json'), 'utf8')) as Record<string, string>;
    assert.equal(decryptV10(Buffer.from(saved['account:c:imap']!, 'base64'), key), 'nove');
    assert.equal(saved['account:a:imap'] !== undefined, true, 'other secrets are kept');

    await s.delete('account:a:imap');
    assert.equal(await s.get('account:a:imap'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only used where the app left a DPAPI key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'winsafe-'));
  try {
    assert.equal(WindowsSafeStorageSecretStore.available(dir), false);
    writeFileSync(join(dir, 'Local State'), '{}');
    assert.equal(WindowsSafeStorageSecretStore.available(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
