import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImapFlow } from 'imapflow';
import { SMTPServer } from 'smtp-server';
import { EmailCore, MemorySecretStore } from '../core/index.js';

const require = createRequire(import.meta.url);
const hoodiecrow = require('hoodiecrow-imap') as (opts: unknown) => { listen(p: number, cb?: () => void): void; close(cb?: () => void): void };

export const msg = (o: { id: string; from: string; subject: string; body: string; date: string; extra?: string }) =>
  `From: ${o.from}\nTo: Test User <testuser@example.com>\nSubject: ${o.subject}\nMessage-ID: <${o.id}>\nDate: ${o.date}\n${o.extra ?? ''}MIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n${o.body}\n`;

/** In-memory IMAP server + SMTP sink + an EmailCore with one account, for integration tests. */
export async function mailFixture(imapPort: number, smtpPort: number) {
  const imap = hoodiecrow({
    plugins: ['IDLE', 'UIDPLUS', 'MOVE', 'SPECIAL-USE', 'ENABLE', 'CONDSTORE', 'UNSELECT', 'ID'],
    storage: {
      INBOX: {},
      '': {
        separator: '/',
        folders: {
          Sent: { 'special-use': '\\Sent' },
          Drafts: { 'special-use': '\\Drafts' },
          Trash: { 'special-use': '\\Trash' },
          Archive: { 'special-use': '\\Archive' },
          Junk: { 'special-use': '\\Junk' },
        },
      },
    },
  });
  await new Promise<void>((r) => imap.listen(imapPort, r));
  const sent: { to: string[]; raw: string }[] = [];
  const smtp = new SMTPServer({
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    onAuth: (a, _s, cb) => (a.password === 'testpass' ? cb(null, { user: a.username }) : cb(new Error('bad auth'))),
    onData: (stream, session, cb) => {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        sent.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(smtpPort, '127.0.0.1', r));

  const inject = async (raw: string, folder = 'INBOX') => {
    const c = new ImapFlow({ host: '127.0.0.1', port: imapPort, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
    await c.connect();
    await c.append(folder, Buffer.from(raw.replace(/\r?\n/g, '\r\n')));
    await c.logout();
  };

  const dataDir = mkdtempSync(join(tmpdir(), 'emailapp-test-'));
  const core = new EmailCore({ dataDir, secrets: new MemorySecretStore() });
  const account = await core.addAccount({
    email: 'testuser@example.com',
    displayName: 'Test User',
    imap: { host: '127.0.0.1', port: imapPort, secure: false, user: 'testuser' },
    smtp: { host: '127.0.0.1', port: smtpPort, secure: false, user: 'testuser' },
    imapPassword: 'testpass',
    settings: { initialSyncDays: 0 },
  });

  return {
    core,
    account,
    sent,
    inject,
    dataDir,
    async close() {
      await core.close();
      await new Promise<void>((r) => smtp.close(() => r()));
      await new Promise<void>((r) => imap.close(() => r()));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
