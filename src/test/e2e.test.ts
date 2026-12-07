/**
 * End-to-end test against an in-memory IMAP server (hoodiecrow) and a local SMTP sink (smtp-server).
 * Run: npm run build && npm test
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { ImapFlow } from 'imapflow';
import { SMTPServer } from 'smtp-server';
import { Agent, EmailCore, MemorySecretStore, type Change } from '../core/index.js';
import { decodeKeyword, encodeKeyword } from '../core/mime/parse.js';
import { tagHue } from '../core/tags.js';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const hoodiecrow = require('hoodiecrow-imap') as (opts: unknown) => { listen(p: number, cb?: () => void): void; close(cb?: () => void): void };

const IMAP_PORT = 11143;
const SMTP_PORT = 11025;

let imapServer: ReturnType<typeof hoodiecrow>;
let smtpServer: SMTPServer;
const smtpInbox: { envelopeTo: string[]; raw: string }[] = [];
let core: EmailCore;
let accountId: string;
let dataDir: string;

const helper = () =>
  new ImapFlow({ host: '127.0.0.1', port: IMAP_PORT, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });

async function inject(raw: string, folder = 'INBOX', flags: string[] = []) {
  const c = helper();
  await c.connect();
  await c.append(folder, Buffer.from(raw.replace(/\r?\n/g, '\r\n')), flags);
  await c.logout();
}

const msg = (o: { id: string; from: string; subject: string; body: string; date: string; extra?: string }) =>
  `From: ${o.from}\nTo: Test User <testuser@example.com>\nSubject: ${o.subject}\nMessage-ID: <${o.id}>\nDate: ${o.date}\n${o.extra ?? ''}MIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n${o.body}\n`;

const withAttachment = `From: Účetní <ucetni@firma.cz>
To: testuser@example.com
Subject: Faktura 2026-11
Message-ID: <faktura-1@firma.cz>
Date: Wed, 25 Nov 2026 09:00:00 +0100
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="XYZ"

--XYZ
Content-Type: text/plain; charset=utf-8

V příloze posílám fakturu.
--XYZ
Content-Type: application/pdf; name="faktura.pdf"
Content-Disposition: attachment; filename="faktura.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJcOkw7zDtsOfCg==
--XYZ--
`;

before(async () => {
  imapServer = hoodiecrow({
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
  await new Promise<void>((r) => imapServer.listen(IMAP_PORT, r));

  smtpServer = new SMTPServer({
    disabledCommands: ['STARTTLS'],
    authOptional: false,
    allowInsecureAuth: true,
    onAuth: (auth, _s, cb) => (auth.password === 'testpass' ? cb(null, { user: auth.username }) : cb(new Error('bad auth'))),
    onData: (stream, session, cb) => {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        smtpInbox.push({ envelopeTo: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString('utf8') });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtpServer.listen(SMTP_PORT, '127.0.0.1', r));

  await inject(msg({ id: 'a1@x.cz', from: 'Jana Nováková <jana@x.cz>', subject: 'Žluťoučký kůň', body: 'Příliš žluťoučký kůň úpěl ďábelské ódy.', date: 'Mon, 23 Nov 2026 10:00:00 +0100' }));
  await inject(
    msg({
      id: 'a2@x.cz',
      from: 'Petr <petr@y.cz>',
      subject: 'Re: Žluťoučký kůň',
      body: 'Souhlasím.',
      date: 'Tue, 24 Nov 2026 10:00:00 +0100',
      extra: 'In-Reply-To: <a1@x.cz>\nReferences: <a1@x.cz>\n',
    }),
  );
  await inject(withAttachment);

  dataDir = mkdtempSync(join(tmpdir(), 'emailapp-test-'));
  core = new EmailCore({ dataDir, secrets: new MemorySecretStore() });
});

after(async () => {
  await core?.close();
  await new Promise<void>((r) => smtpServer.close(() => r()));
  await new Promise<void>((r) => imapServer.close(() => r()));
  rmSync(dataDir, { recursive: true, force: true });
});

test('add account verifies IMAP and SMTP', async () => {
  await assert.rejects(
    core.addAccount({
      email: 'testuser@example.com',
      imap: { host: '127.0.0.1', port: IMAP_PORT, secure: false, user: 'testuser' },
      smtp: { host: '127.0.0.1', port: SMTP_PORT, secure: false, user: 'testuser' },
      imapPassword: 'wrong',
    }),
    /Přihlášení k IMAP selhalo/,
  );
  const a = await core.addAccount({
    email: 'TestUser@example.com',
    displayName: 'Test User',
    imap: { host: '127.0.0.1', port: IMAP_PORT, secure: false, user: 'testuser' },
    smtp: { host: '127.0.0.1', port: SMTP_PORT, secure: false, user: 'testuser' },
    imapPassword: 'testpass',
    signature: 'Test User\nemailApp',
    settings: { initialSyncDays: 0 },
  });
  accountId = a.id;
  assert.equal(a.email, 'testuser@example.com');
  assert.equal(a.aiPolicy.level, 'draft');
});

test('initial sync: folders, messages, bodies, threads', async () => {
  const [r] = await core.sync(accountId);
  assert.deepEqual(r!.errors, []);
  assert.equal(r!.added, 3);
  const folders = core.listFolders(accountId);
  const uses = Object.fromEntries(folders.map((f) => [f.specialUse, f.path]));
  assert.equal(uses['inbox'], 'INBOX');
  assert.equal(uses['sent'], 'Sent');
  assert.equal(uses['archive'], 'Archive');
  const inbox = folders.find((f) => f.specialUse === 'inbox')!;
  assert.equal(inbox.total, 3);
  assert.equal(inbox.unread, 3);

  const { messages } = core.search({ accountId, folder: 'inbox' });
  assert.equal(messages[0]!.subject, 'Faktura 2026-11'); // newest first
  const original = messages.find((m) => m.messageId === 'a1@x.cz')!;
  const reply = messages.find((m) => m.messageId === 'a2@x.cz')!;
  assert.equal(reply.threadId, original.threadId, 'reply is threaded with its parent');
  assert.equal(original.from?.name, 'Jana Nováková');
  assert.match(original.snippet, /ďábelské ódy/);

  const faktura = await core.getMessage(messages[0]!.id);
  assert.equal(faktura.hasAttachments, true);
  assert.equal(faktura.attachments[0]!.filename, 'faktura.pdf');
  const att = await core.getAttachment(faktura.attachments[0]!.id);
  assert.equal(att.content.subarray(0, 5).toString(), '%PDF-');

  const thread = await core.getThread(original.id);
  assert.deepEqual(thread.map((m) => m.messageId), ['a1@x.cz', 'a2@x.cz']);
});

test('full-text search is diacritics-insensitive and prefix-matching', () => {
  assert.equal(core.search({ text: 'zlutoucky kun' }).total, 2); // a1 body+subject, a2 subject
  assert.equal(core.search({ text: 'dabelske ody' }).total, 1);
  assert.equal(core.search({ text: 'zlutouc' }).total, 2);
  assert.equal(core.search({ text: 'faktura.pdf' }).total, 1);
  assert.equal(core.search({ from: 'jana' }).total, 1);
  assert.equal(core.search({ hasAttachment: true }).total, 1);
  assert.equal(core.search({ since: '2026-11-24', before: '2026-11-25' }).total, 1);
});

test('flags round-trip to the server', async () => {
  const { messages } = core.search({ accountId, folder: 'inbox', order: 'oldest' });
  const ids = messages.map((m) => m.id);
  await core.setFlags([ids[0]!], { seen: true, flagged: true, addKeywords: ['work'] });
  const m = core.search({ accountId, flagged: true }).messages[0]!;
  assert.equal(m.id, ids[0]);
  assert.deepEqual(m.flags.keywords, ['work']);
  assert.equal(core.search({ keyword: 'work' }).total, 1);

  const c = helper();
  await c.connect();
  await c.mailboxOpen('INBOX');
  const f = await c.fetchOne(String(messages[0]!.uid), { flags: true }, { uid: true });
  await c.logout();
  assert.ok(f && f.flags?.has('\\Seen') && f.flags.has('\\Flagged') && f.flags.has('work'));
});

test('tags with spaces and diacritics are encoded for the server and decoded back', async () => {
  const { messages } = core.search({ accountId, folder: 'inbox', order: 'oldest' });
  const tag = 'Poptávka 3D tisk';
  await core.setFlags([messages[0]!.id], { addKeywords: [tag] });
  assert.ok(core.search({ keyword: tag }).messages.some((m) => m.id === messages[0]!.id));

  const c = helper();
  await c.connect();
  await c.mailboxOpen('INBOX');
  const f = await c.fetchOne(String(messages[0]!.uid), { flags: true }, { uid: true });
  await c.logout();
  assert.ok(f && f.flags?.has('Popt=c3=a1vka=203D=20tisk'), `server flags: ${[...(f ? f.flags ?? [] : [])]}`);

  await core.setFlags([messages[0]!.id], { removeKeywords: [tag] });
  assert.equal(core.search({ keyword: tag }).total, 0);
});

test('tag list counts tags and hides system keywords like NonJunk', async () => {
  const { messages } = core.search({ accountId, folder: 'inbox', order: 'oldest' });
  await core.setFlags([messages[0]!.id], { addKeywords: ['NonJunk', 'Zákazník'] });
  const tags = core.listTags();
  assert.ok(tags.some((t) => t.name === 'Zákazník' && t.count === 1));
  assert.ok(!tags.some((t) => t.name.toLowerCase() === 'nonjunk'));
  assert.equal(tagHue('Zákazník'), tagHue(' zákazník '));
  await core.setFlags([messages[0]!.id], { removeKeywords: ['NonJunk', 'Zákazník'] });
});

test('keyword encoding round-trips and leaves plain keywords alone', () => {
  assert.equal(encodeKeyword('work'), 'work');
  assert.equal(encodeKeyword('$Label1'), '$Label1');
  assert.equal(encodeKeyword('odpovědět!'), 'odpov=c4=9bd=c4=9bt!');
  assert.equal(decodeKeyword('odpov=c4=9bd=c4=9bt!'), 'odpovědět!');
  assert.equal(decodeKeyword('a=zz'), 'a=zz');
  assert.equal(decodeKeyword('=ff'), '=ff');
  for (const s of ['Poptávka 3D tisk', 'a=b', '(x) "y" 100%', 'žluťoučký kůň']) {
    assert.match(encodeKeyword(s), /^[A-Za-z0-9!#$&'+,\-./:;<>?@^_`|~[=]+$/);
    assert.equal(decodeKeyword(encodeKeyword(s)), s);
  }
});

test('external changes are picked up by sync', async () => {
  const before_ = core.changesSince(0).cursor;
  const c = helper();
  await c.connect();
  await c.mailboxOpen('INBOX');
  const { messages } = core.search({ accountId, folder: 'inbox', order: 'oldest' });
  await c.messageFlagsAdd(String(messages[1]!.uid), ['\\Seen'], { uid: true });
  await c.logout();
  const [r] = await core.sync(accountId);
  assert.equal(r!.updated, 1);
  const ch = core.changesSince(before_);
  assert.ok(ch.changes.some((x) => x.kind === 'message.updated' && Number(x.entityId) === messages[1]!.id));
});

test('move keeps the cached body (UIDPLUS) and archive works', async () => {
  const faktura = core.search({ accountId, subject: 'Faktura' }).messages[0]!;
  await core.archive([faktura.id]);
  const moved = await core.getMessage(faktura.id);
  assert.equal(moved.folder, 'Archive');
  assert.match(moved.text, /posílám fakturu/);
  const [r] = await core.sync(accountId);
  assert.equal(r!.added, 0, 'relocated message is not downloaded again');
  assert.equal(core.search({ subject: 'Faktura' }).total, 1);
});

test('send a reply: SMTP, Sent copy, \\Answered, threading', async () => {
  const original = core.search({ accountId, from: 'jana' }).messages[0]!;
  const res = await core.send({
    accountId,
    to: ['jana@x.cz'],
    bcc: ['skryty@example.com'],
    subject: 'Re: Žluťoučký kůň',
    text: 'Díky!',
    replyToMessageId: original.id,
  });
  assert.deepEqual(res.accepted.sort(), ['jana@x.cz', 'skryty@example.com']);
  assert.equal(res.savedToSent, true);
  const wire = smtpInbox.at(-1)!;
  assert.deepEqual(wire.envelopeTo.sort(), ['jana@x.cz', 'skryty@example.com']);
  assert.doesNotMatch(wire.raw, /^Bcc:/im, 'Bcc is not sent on the wire');
  assert.match(wire.raw, /In-Reply-To: <a1@x\.cz>/);
  assert.match(wire.raw, /^--(?: |=20)$/m, 'signature appended (quoted-printable)');

  const sent = core.search({ accountId, folder: 'sent' }).messages;
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.threadId, original.threadId);
  assert.equal(core.search({ accountId, from: 'jana' }).messages[0]!.flags.answered, true);
});

test('save draft to Drafts', async () => {
  const d = await core.saveDraft({ accountId, to: ['someone@example.com'], subject: 'Koncept', text: 'Rozepsáno' });
  const drafts = core.search({ accountId, folder: 'drafts' }).messages;
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]!.messageId, d.messageId);
  assert.equal(drafts[0]!.flags.draft, true);
});

test('a saved reply draft loads back for editing: same thread, attachments, signature not doubled', async () => {
  await core.updateAccount(accountId, { signature: 'Jakub\nJL Studio' });
  const original = core.search({ accountId, folder: 'inbox', order: 'oldest' }).messages[0]!;
  const input = await core.replyInput(original.id, { text: 'Na tom pracuji.', quote: false });
  const saved = await core.saveDraft({ ...input, attachments: [{ filename: 'kalkulace.txt', content: 'cena', contentType: 'text/plain' }] });
  const draft = core.search({ accountId, folder: 'drafts' }).messages.find((m) => m.messageId === saved.messageId)!;
  assert.ok(core.isDraft(draft.id));
  assert.equal(core.isDraft(original.id), false);

  const back = await core.draftInput(draft.id);
  assert.equal(back.text?.trim(), 'Na tom pracuji.');
  assert.equal(back.replyToMessageId, original.id);
  assert.equal(back.subject, input.subject);
  assert.deepEqual(back.to.map((a) => (typeof a === 'string' ? a : a.address)), input.to.map((a) => (typeof a === 'string' ? a : a.address)));
  assert.deepEqual(back.attachments?.map((a) => a.filename), ['kalkulace.txt']);
  await assert.rejects(core.draftInput(original.id), /not a draft/);

  await core.deletePermanently([draft.id]);

  // HTML signature only: the draft is saved as HTML + text, and loads back without the signature
  await core.updateAccount(accountId, { signature: '', settings: { messageFormat: 'html', signatureHtml: '<p><b>Jakub</b><br>JL Studio</p>' } });
  const saved2 = await core.saveDraft({ ...input, text: 'Druhá verze.' });
  const draft2 = core.search({ accountId, folder: 'drafts' }).messages.find((m) => m.messageId === saved2.messageId)!;
  const detail = await core.getMessage(draft2.id);
  assert.match(detail.html ?? '', /<b>Jakub<\/b>/);
  assert.equal((await core.draftInput(draft2.id)).text?.trim(), 'Druhá verze.');
  await core.deletePermanently([draft2.id]);
  await core.updateAccount(accountId, { signature: '', settings: { signatureHtml: '' } });
});

test('trash and permanent delete', async () => {
  const reply = core.search({ accountId, subject: 'Re: Žluť', folder: 'inbox' }).messages[0]!;
  await core.trash([reply.id]);
  assert.equal(core.search({ folder: 'trash' }).total, 1);
  await core.deletePermanently([reply.id]);
  assert.equal(core.search({ folder: 'trash' }).total, 0);
  const [r] = await core.sync(accountId);
  assert.equal(r!.removed, 0);
});

test('IDLE push delivers new mail without polling', async () => {
  core.startSync();
  await new Promise((r) => setTimeout(r, 1500)); // let the first background sync finish and IDLE start
  const got = new Promise<Change>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no push within 8 s')), 8000);
    core.on('change', (c) => {
      if (c.kind === 'message.added' && c.data['subject'] === 'Push test') {
        clearTimeout(t);
        resolve(c);
      }
    });
  });
  await inject(msg({ id: 'push@x.cz', from: 'push@x.cz', subject: 'Push test', body: 'IDLE', date: new Date().toUTCString() }));
  const c = await got;
  assert.equal(c.accountId, accountId);
});

test('pictures embedded in the message (cid:) are shown as data: URLs', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await inject(`From: STARNET <fakturace@starnet.cz>
To: Test User <testuser@example.com>
Subject: Údaje pro platbu
Message-ID: <cid-test@stis>
Date: ${new Date().toUTCString()}
MIME-Version: 1.0
Content-Type: multipart/related; boundary="REL"

--REL
Content-Type: text/html; charset=utf-8

<p>Platba</p><img src="cid:qr123@symfony"><img src="CID:missing@x">
--REL
Content-Type: image/png; name="qrcode.png"
Content-Transfer-Encoding: base64
Content-ID: <qr123@symfony>
Content-Disposition: inline; filename="qrcode.png"

${png}
--REL--
`);
  await core.sync(accountId);
  const id = core.search({ accountId, subject: 'Údaje pro platbu' }).messages[0]!.id;
  const m = await core.getMessage(id);
  const html = (await core.htmlWithInlineImages(m))!;
  assert.ok(html.includes(`src="data:image/png;base64,${png}"`), html);
  assert.ok(html.includes('src="CID:missing@x"'), 'an unknown part is left alone');
  assert.equal(await core.htmlWithInlineImages(m), html, 'remembered');
});

test('mail missing from the "days" window is filled in, without counting as new mail', async () => {
  await core.createFolder(accountId, 'Okno');
  const old = new Date(Date.now() - 200 * 86400_000).toUTCString();
  // SEARCH SINCE looks at the internal date, so the old message is appended with an old one
  const c = helper();
  await c.connect();
  await c.append('Okno', Buffer.from(msg({ id: 'old-1@x.cz', from: 'a@x.cz', subject: 'Stará', body: 'stará', date: old }).replace(/\r?\n/g, '\r\n')), [], new Date(old));
  await c.logout();
  await inject(msg({ id: 'new-1@x.cz', from: 'a@x.cz', subject: 'Nová', body: 'nová', date: new Date().toUTCString() }), 'Okno');

  const acc = core.listAccounts().find((a) => a.id === accountId)!;
  await core.updateAccount(accountId, { settings: { ...acc.settings, initialSyncDays: 30 } });
  const subjects = () => core.search({ accountId, folder: 'Okno' }).messages.map((m) => m.subject).sort();
  const added: Change[] = [];
  const onChange = (ch: Change) => ch.kind === 'message.added' && ch.data['folder'] === 'Okno' && added.push(ch);
  core.on('change', onChange);
  try {
    await core.sync(accountId);
    const first = subjects();
    assert.deepEqual(first, ['Nová'], 'only mail from the last 30 days at first');
    await core.updateAccount(accountId, { settings: { ...acc.settings, initialSyncDays: 0 } });
    await core.sync(accountId);
    assert.deepEqual(subjects(), ['Nová', 'Stará'], 'the longer window fills in older mail');
    assert.ok(added.length >= 1 && added.every((ch) => ch.data['fresh'] === false), 'none of it counts as new mail');

    await inject(msg({ id: 'new-2@x.cz', from: 'a@x.cz', subject: 'Úplně nová', body: 'x', date: new Date().toUTCString() }), 'Okno');
    await core.sync(accountId);
    assert.equal(added.at(-1)!.data['fresh'], true, 'mail that arrived since the last sync is new');
  } finally {
    core.off('change', onChange);
    const a2 = core.listAccounts().find((a) => a.id === accountId)!;
    await core.updateAccount(accountId, { settings: { ...a2.settings, initialSyncDays: 0 } });
  }
});

test('renaming a folder keeps its downloaded mail and subfolders, and mail rules follow it', async () => {
  await core.createFolder(accountId, 'Projekty');
  await core.createFolder(accountId, 'Projekty/Stare');
  await inject(msg({ id: 'ren-1@x.cz', from: 'a@x.cz', subject: 'Ve složce', body: 'x', date: new Date().toUTCString() }), 'Projekty');
  await inject(msg({ id: 'ren-2@x.cz', from: 'a@x.cz', subject: 'V podsložce', body: 'y', date: new Date().toUTCString() }), 'Projekty/Stare');
  await core.sync(accountId);
  const before = core.search({ accountId, folder: 'Projekty' }).messages[0]!;
  const rule = core.playbook.createRule({ name: 'Do projektů', accountId: null, match: 'all', conditions: [{ field: 'from', op: 'contains', value: 'a@x.cz' }], actions: [{ type: 'move', folder: 'Projekty/Stare' }] }, 'vy');
  try {
    await new Agent(core, 'user', 'desktop').renameFolder(accountId, 'Projekty', 'Zakázky');
    const paths = core.listFolders(accountId).map((f) => f.path);
    assert.ok(paths.includes('Zakázky') && paths.includes('Zakázky/Stare'), `renamed with subfolder: ${paths.join(', ')}`);
    assert.ok(!paths.some((p) => p.startsWith('Projekty')), 'the old name is gone');
    const after = core.search({ accountId, folder: 'Zakázky' }).messages;
    assert.equal(after[0]?.id, before.id, 'the same local message, not downloaded again');
    assert.equal(core.search({ accountId, folder: 'Zakázky/Stare' }).messages[0]?.subject, 'V podsložce');
    assert.deepEqual(core.playbook.getRule(rule.id)?.actions, [{ type: 'move', folder: 'Zakázky/Stare' }], 'the rule moves mail to the new name');
    await core.sync(accountId);
    assert.equal(core.search({ accountId, folder: 'Zakázky' }).messages[0]?.id, before.id, 'a sync after the rename changes nothing');
  } finally {
    core.playbook.deleteRule(rule.id, 'vy');
  }
});
