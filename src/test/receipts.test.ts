/** Read receipts (MDN) and delivery reports (DSN): recognised, kept off the lists, shown on the sent message. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseListUnsubscribe, parseReceipt, unsubscribeFromHtml } from '../core/mime/parse.js';
import { mailFixture, msg } from './fixtures.js';

const mdn = (orig: string, disposition = 'manual-action/MDN-sent-manually; displayed') => `From: Petr <petr@example.org>
To: testuser@example.com
Subject: Přečteno: Nabídka
Message-ID: <mdn-${orig}>
Date: Wed, 09 Dec 2026 10:00:00 +0100
MIME-Version: 1.0
Content-Type: multipart/report; report-type=disposition-notification;
 boundary="b1"

--b1
Content-Type: text/plain; charset=utf-8

Zpráva byla zobrazena.

--b1
Content-Type: message/disposition-notification

Reporting-UA: mail.example.org; Thunderbird
Final-Recipient: rfc822;petr@example.org
Original-Message-ID: <${orig}>
Disposition: ${disposition}

--b1--
`;

const dsn = (orig: string, action: string, envid = true) => `From: Mail Delivery System <MAILER-DAEMON@example.com>
To: testuser@example.com
Subject: Delivery Status Notification
Message-ID: <dsn-${action}-${orig}>
Date: Wed, 09 Dec 2026 10:01:00 +0100
MIME-Version: 1.0
Content-Type: multipart/report; report-type=delivery-status; boundary="b2"

--b2
Content-Type: text/plain

Your message was ${action}.

--b2
Content-Type: message/delivery-status

Reporting-MTA: dns; mx.example.com
${envid ? `Original-Envelope-Id: ${orig}\n` : ''}
Final-Recipient: rfc822; petr@example.org
Action: ${action}
Status: 2.0.0

--b2
Content-Type: text/rfc822-headers

From: Test User <testuser@example.com>
Subject: Nabídka
Message-ID: <${orig}>

--b2--
`;

test('parseReceipt reads MDNs and DSNs', () => {
  assert.deepEqual(parseReceipt(mdn('a@x')), { for: 'a@x', kind: 'read', by: 'petr@example.org' });
  assert.equal(parseReceipt(mdn('a@x', 'automatic-action/MDN-sent-automatically; deleted'))?.kind, 'deleted');
  assert.deepEqual(parseReceipt(dsn('b@x', 'delivered')), { for: 'b@x', kind: 'delivered', by: 'petr@example.org' });
  assert.equal(parseReceipt(dsn('b@x', 'failed'))?.kind, 'failed');
  // without an envelope id the returned headers name the message, not the report's own Message-ID
  assert.equal(parseReceipt(dsn('c@x', 'delayed', false))?.for, 'c@x');
  assert.equal(parseReceipt(msg({ id: 'n@x', from: 'a@b.cz', subject: 's', body: 'b', date: 'Wed, 09 Dec 2026 10:00:00 +0100' })), null);
});

let fx: Awaited<ReturnType<typeof mailFixture>>;
before(async () => {
  fx = await mailFixture(11743, 11725);
  await fx.core.sync();
});
after(() => fx.close());

test('receipts are hidden from the lists and shown on the message they confirm', async () => {
  const { core, account, inject } = fx;
  const sent = await core.send({ accountId: account.id, to: ['petr@example.org'], subject: 'Nabídka', text: 'Dobrý den', requestReadReceipt: true });
  await core.sync();
  await inject(mdn(sent.messageId));
  await inject(dsn(sent.messageId, 'delivered'));
  // a bounce for a message that is not ours stays visible as ordinary mail
  await inject(dsn('cizi@jinde.cz', 'failed'));
  const changes: unknown[] = [];
  core.on('change', (c: { kind: string; data: Record<string, unknown> }) => c.kind === 'message.added' && changes.push(c.data));
  await core.sync();

  const inbox = core.store.search({ accountId: account.id, folder: 'inbox' }).messages;
  assert.deepEqual(inbox.map((m) => m.subject), ['Delivery Status Notification']);
  const folders = core.store.listFolders(account.id);
  assert.equal(folders.find((f) => f.specialUse === 'inbox')!.total, 1);

  const own = core.store.search({ accountId: account.id, folder: 'sent' }).messages.find((m) => m.messageId === sent.messageId)!;
  assert.deepEqual(own.receipts?.map((r) => r.kind).sort(), ['delivered', 'read']);
  assert.equal(own.receipts?.[0]?.by, 'petr@example.org');
  assert.deepEqual((await core.getMessage(own.id)).receipts?.length, 2);
  // the hidden ones do not notify
  assert.equal(changes.filter((d) => (d as { receipt?: boolean }).receipt).length, 2);

  // once recorded, the receipt messages go to the trash; the pills stay, even after the trash is emptied
  const trashed = async () => {
    for (let i = 0; i < 50; i++) {
      await core.sync();
      const t = core.store.listFolders(account.id).find((f) => f.specialUse === 'trash')!;
      const all = core.store.idsInFolderSince(t.id);
      if (all.length === 2) return all;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('receipts not moved to trash');
  };
  const inTrash = await trashed();
  assert.equal(core.store.search({ accountId: account.id, folder: 'trash' }).total, 0, 'still hidden in the trash');
  await core.deletePermanently(inTrash);
  await core.sync();
  const after = core.store.getSummary(own.id)!;
  assert.deepEqual(after.receipts?.map((r) => r.kind).sort(), ['delivered', 'read']);
});

// ------------------------------------------------------------------ newsletters: unsubscribe

test('parseListUnsubscribe and unsubscribeFromHtml find how to leave a newsletter', () => {
  assert.deepEqual(parseListUnsubscribe('<mailto:leave@list.example?subject=unsub>, <https://list.example/u?id=1>', 'List-Unsubscribe=One-Click'), {
    url: 'https://list.example/u?id=1',
    mailto: 'mailto:leave@list.example?subject=unsub',
    oneClick: true,
  });
  assert.deepEqual(parseListUnsubscribe('<mailto:leave@list.example>'), { mailto: 'mailto:leave@list.example' });
  assert.deepEqual(parseListUnsubscribe('<http://list.example/u>', 'List-Unsubscribe=One-Click'), { url: 'http://list.example/u' }, 'one click only over https');
  assert.equal(parseListUnsubscribe('nothing here'), null);
  assert.equal(parseListUnsubscribe(undefined), null);

  const html = `<p><a href="https://shop.example/">E-shop</a></p>
    <p>Nechcete už dostávat novinky? <a href="https://shop.example/newsletter/x?a=1&amp;b=2"><span>Odhlásit se z odběru</span></a></p>`;
  assert.deepEqual(unsubscribeFromHtml(html), { url: 'https://shop.example/newsletter/x?a=1&b=2', fromBody: true });
  assert.deepEqual(unsubscribeFromHtml('<a href="https://x.example/unsubscribe/123">here</a>'), { url: 'https://x.example/unsubscribe/123', fromBody: true });
  assert.equal(unsubscribeFromHtml('<a href="https://bank.example/">Přihlásit se</a> <a href="mailto:x@y.cz">unsubscribe</a>'), null);
  assert.equal(unsubscribeFromHtml(null), null);
});

test('newsletters carry their unsubscribe link in the message list', async () => {
  const { core, account, inject } = fx;
  await inject(`From: Novinky <news@shop.example>
To: testuser@example.com
Subject: Newsletter s hlavickou
Message-ID: <nl-1@shop.example>
Date: Wed, 09 Dec 2026 11:00:00 +0100
List-Unsubscribe: <https://shop.example/u/1>,
 <mailto:leave@shop.example>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Akce!
`);
  await inject(`From: Akce <akce@other.example>
To: testuser@example.com
Subject: Newsletter bez hlavicky
Message-ID: <nl-2@other.example>
Date: Wed, 09 Dec 2026 11:05:00 +0100
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<p>Sleva</p><a href="https://other.example/odhlasit?u=2">Odhlásit odběr</a>
`);
  await core.sync();
  const find = (subject: string) => core.store.search({ accountId: account.id, folder: 'inbox', subject }).messages[0]!;
  const withHeader = find('Newsletter s hlavickou');
  assert.deepEqual(withHeader.unsubscribe, { url: 'https://shop.example/u/1', mailto: 'mailto:leave@shop.example', oneClick: true });
  // the body may come in a later pass; the link in it is found once it is there
  await core.getMessage(find('Newsletter bez hlavicky').id);
  assert.deepEqual(core.store.getSummary(find('Newsletter bez hlavicky').id)!.unsubscribe, { url: 'https://other.example/odhlasit?u=2', fromBody: true });
});

const newsletter = (id: string, from: string, date: Date, head = '') => `From: ${from}
To: testuser@example.com
Subject: ${id}
Message-ID: <${id}@nl.example>
Date: ${date.toUTCString()}
${head}MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<p>Sleva</p><a href="https://nl.example/odhlasit">Odhlásit odběr</a>
`;

test('one-click unsubscribe is a success only when the server accepts the POST itself', async () => {
  const { core, account, inject } = fx;
  const hits: string[] = [];
  const web = createServer((q, r) => {
    let body = '';
    q.on('data', (c: Buffer) => (body += c.toString()));
    q.on('end', () => {
      hits.push(`${q.method} ${q.url} ${body}`);
      if (q.url === '/page') r.writeHead(302, { location: '/really' }).end();
      else if (q.url === '/moved') r.writeHead(308, { location: '/ok' }).end();
      else if (q.url === '/gone') r.writeHead(404).end();
      else r.end('ok');
    });
  });
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
    await inject(newsletter('oneclick', 'Klik <klik@nl.example>', new Date()));
    await core.sync();
    const id = core.store.search({ accountId: account.id, subject: 'oneclick' }).messages[0]!.id;
    const run = async (path: string) => {
      hits.length = 0;
      core.store.setUnsubscribe(id, { url: base + path, oneClick: true });
      const r = await core.unsubscribe(id);
      return { r, u: core.store.getSummary(id)!.unsubscribed! };
    };

    const page = await run('/page');
    assert.deepEqual(page.r, { open: `${base}/page`, refused: true }, 'a redirect to a page is not a success');
    assert.equal(page.u.state, 'pending');
    assert.equal(page.u.detail, 'HTTP 302');
    assert.deepEqual(hits, ['POST /page List-Unsubscribe=One-Click'], 'the page is left to the user');

    assert.equal((await run('/gone')).u.state, 'pending');

    const moved = await run('/moved');
    assert.ok('done' in moved.r);
    assert.deepEqual(hits, ['POST /moved List-Unsubscribe=One-Click', 'POST /ok List-Unsubscribe=One-Click']);

    const ok = await run('/ok');
    assert.ok('done' in ok.r);
    assert.equal(ok.u.state, 'done');
    assert.equal(ok.u.method, 'oneClick');

    core.setUnsubscribed(id, 'forget');
    assert.equal(core.store.getSummary(id)!.unsubscribed, undefined);
  } finally {
    await new Promise<void>((r) => web.close(() => r()));
  }
});

test('newsletters that keep coming after the grace period show that unsubscribing did not work', async () => {
  const { core, account, inject } = fx;
  const day = 86_400_000;
  const now = Date.now();
  const from = 'Vytrvaly <vytrvaly@nl.example>';
  const get = (subject: string) => core.store.search({ accountId: account.id, subject }).messages[0]!;
  await inject(newsletter('vytrvaly-1', from, new Date(now - day)));
  await core.sync();
  await core.getMessage(get('vytrvaly-1').id);

  const r = await core.unsubscribe(get('vytrvaly-1').id);
  assert.ok('open' in r);
  assert.equal(get('vytrvaly-1').unsubscribed?.state, 'pending');
  core.setUnsubscribed(get('vytrvaly-1').id, 'done');

  await inject(newsletter('vytrvaly-2', from, new Date(now + 2 * day)));
  await inject(msg({ id: 'order@nl.example', from, subject: 'vytrvaly-objednavka', body: 'Potvrzení objednávky', date: new Date(now + 8 * day).toUTCString() }));
  await core.sync();
  await core.getMessage(get('vytrvaly-2').id);
  await core.getMessage(get('vytrvaly-objednavka').id);
  assert.equal(get('vytrvaly-1').unsubscribed?.state, 'done', 'neither mail within the grace period nor an order counts');
  assert.equal(get('vytrvaly-objednavka').unsubscribed, undefined);

  await inject(newsletter('vytrvaly-3', from, new Date(now + 9 * day)));
  await core.sync();
  await core.getMessage(get('vytrvaly-3').id);
  assert.equal(get('vytrvaly-1').unsubscribed?.state, 'still');
  assert.ok(get('vytrvaly-3').unsubscribed?.lastAt);
});

test('older mail learns of one click from its headers; an unsubscribe by mail is done once sent', async () => {
  const { core, account, inject } = fx;
  const get = (subject: string) => core.store.search({ accountId: account.id, subject }).messages[0]!;
  await inject(newsletter('stara', 'Stara <stara@nl.example>', new Date(), 'List-Unsubscribe: <https://nl.example/one>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\n'));
  await inject(newsletter('mailem', 'Mailem <mailem@nl.example>', new Date(), 'List-Unsubscribe: <mailto:Leave@nl.example?subject=unsub>\n'));
  await core.sync();

  // as if downloaded before the header was looked at
  core.store.setUnsubscribe(get('stara').id, { url: 'https://nl.example/odhlasit', fromBody: true });
  assert.deepEqual(await core.unsubscribeInfo(get('stara').id), { url: 'https://nl.example/one', oneClick: true });
  assert.equal(get('stara').unsubscribe?.oneClick, true);

  assert.ok('mailto' in (await core.unsubscribe(get('mailem').id)));
  assert.equal(get('mailem').unsubscribed?.state, 'pending');
  await core.send({ accountId: account.id, to: ['leave@nl.example'], subject: 'unsub', text: '' });
  assert.equal(get('mailem').unsubscribed?.state, 'done');
});
