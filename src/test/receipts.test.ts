/** Read receipts (MDN) and delivery reports (DSN): recognised, kept off the lists, shown on the sent message. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt } from '../core/mime/parse.js';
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
