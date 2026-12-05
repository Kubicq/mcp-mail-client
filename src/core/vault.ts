import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';

/**
 * A password-protected box for what must not lie in the shared folder in plain text (account servers
 * and passwords). AES-256-GCM with a key derived from the user's sync password by scrypt; a wrong
 * password fails the GCM check, so it is told apart from a damaged file.
 */
export interface Sealed {
  kdf: 'scrypt';
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

const N = 2 ** 15;
const keys = new Map<string, Promise<Buffer>>();

function key(password: string, salt: string): Promise<Buffer> {
  const k = createHash('sha256').update(`${salt}\0${password}`).digest('hex');
  let p = keys.get(k);
  if (!p) {
    p = new Promise((res, rej) => scrypt(password, Buffer.from(salt, 'base64'), 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, d) => (e ? rej(e) : res(d))));
    keys.set(k, p);
  }
  return p;
}

export const newSalt = () => randomBytes(16).toString('base64');

const CHECK_SALT = Buffer.from('emailapp-sync-password-check').toString('base64');

/**
 * A short code of the password (e.g. "7F2-A9C") to compare on two computers' screens: the same code
 * means the same password. Derived by scrypt like the key, so it is no shortcut for guessing.
 */
export async function passwordCode(password: string): Promise<string> {
  const h = (await key(password, CHECK_SALT)).subarray(0, 3).toString('hex').toUpperCase();
  return `${h.slice(0, 3)}-${h.slice(3)}`;
}

export async function seal(value: unknown, password: string, salt: string): Promise<Sealed> {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await key(password, salt), iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return { kdf: 'scrypt', salt, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** The sealed value, or null when the password does not fit (or the box is damaged). */
export async function open<T>(box: Sealed, password: string): Promise<T | null> {
  try {
    const d = createDecipheriv('aes-256-gcm', await key(password, box.salt), Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')) as T;
  } catch {
    return null;
  }
}
