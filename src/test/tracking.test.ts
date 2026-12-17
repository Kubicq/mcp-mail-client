/** Parcel tracking links of shipping e-mails, and sorting the message list. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findTracking } from '../core/tracking.js';
import { mailFixture, msg } from './fixtures.js';

test('findTracking takes the carrier link from the HTML', () => {
  const html = `<p>Váš balík je na cestě.</p>
    <a href="https://www.dpd.cz/">DPD</a>
    <a href="https://www.dpdgroup.com/cz/mydpd/my-parcels/track?parcelNumber=13123456789012&amp;x=1">Sledovat zásilku</a>
    <a href="https://dpd.cz/unsubscribe">Odhlásit</a>`;
  assert.deepEqual(findTracking({ fromAddress: 'noreply@dpd.cz', subject: 'Váš balíček DPD už je na cestě', html }), {
    carrier: 'DPD',
    url: 'https://www.dpdgroup.com/cz/mydpd/my-parcels/track?parcelNumber=13123456789012&x=1',
  });
  // a shop's own tracking page
  assert.deepEqual(findTracking({ fromAddress: 'obchod@shop.example', subject: 'Objednávka odeslána', html: '<a href="https://shop.example/o/55">Sledovat zásilku</a>' }), {
    carrier: '',
    url: 'https://shop.example/o/55',
  });
});

test('findTracking builds the link from the parcel number', () => {
  assert.deepEqual(findTracking({ fromAddress: 'info@ppl.cz', subject: 'Zásilka na cestě', text: 'Číslo zásilky: 40123456789\nDoručíme zítra.' }), {
    carrier: 'PPL',
    url: 'https://www.ppl.cz/vyhledat-zasilku?shipmentId=40123456789',
    number: '40123456789',
  });
  assert.equal(
    findTracking({ fromAddress: 'shop@example.cz', subject: 'Objednávka odeslána', text: 'Balík jsme předali Zásilkovně, číslo zásilky Z 123 456 7890.' })?.url,
    'https://tracking.packeta.com/cs/?id=Z1234567890',
  );
  assert.equal(
    findTracking({ fromAddress: 'shop@example.cz', subject: 'Odesláno', text: 'Zásilku doručí Česká pošta, podací číslo DR123456789CZ.' })?.carrier,
    'Česká pošta',
  );
  assert.equal(findTracking({ subject: 'Your package has shipped', text: 'UPS tracking: 1Z999AA10123456784' })?.number, '1Z999AA10123456784');
});

test('findTracking leaves other mail alone', () => {
  assert.equal(findTracking({ fromAddress: 'news@shop.example', subject: 'Akce týdne', html: '<a href="https://facebook.com/shop">Sledovat nás</a>' }), null);
  // a number without a carrier or "číslo zásilky" next to it is not a parcel number
  assert.equal(findTracking({ subject: 'Faktura', text: 'Doručení faktury 20261234567, variabilní symbol 40123456789.' }), null);
});

let fx: Awaited<ReturnType<typeof mailFixture>>;
before(async () => {
  fx = await mailFixture(11843, 11825);
});
after(() => fx.close());

test('shipping e-mails carry their tracking link; the list sorts by sender, subject and size', async () => {
  const { core, account, inject } = fx;
  const date = (d: number) => `Wed, ${String(d).padStart(2, '0')} Dec 2026 10:00:00 +0100`;
  await inject(msg({ id: 't1@x', from: 'PPL <info@ppl.cz>', subject: 'Zásilka na cestě', body: 'Číslo zásilky: 40123456789', date: date(1) }));
  await inject(msg({ id: 't2@x', from: 'Alena <alena@example.org>', subject: 'cau', body: 'x'.repeat(4000), date: date(2) }));
  await inject(msg({ id: 't3@x', from: 'zdenek@example.org', subject: 'Ahoj', body: 'kratka', date: date(3) }));
  await core.sync();

  const list = (sort?: 'date' | 'from' | 'subject' | 'size', order?: 'newest' | 'oldest') =>
    core.store.search({ accountId: account.id, folder: 'inbox', sort, order }).messages.map((m) => m.messageId);
  assert.deepEqual(list(), ['t3@x', 't2@x', 't1@x']);
  assert.deepEqual(list('date', 'oldest'), ['t1@x', 't2@x', 't3@x']);
  assert.deepEqual(list('from'), ['t2@x', 't1@x', 't3@x']); // Alena, PPL, zdenek (case-insensitive)
  assert.deepEqual(list('from', 'oldest'), ['t3@x', 't1@x', 't2@x']);
  assert.deepEqual(list('subject'), ['t3@x', 't2@x', 't1@x']); // Ahoj, cau, Zásilka
  assert.equal(list('size')[0], 't2@x');

  const ppl = core.store.search({ accountId: account.id, folder: 'inbox', sort: 'date', order: 'oldest' }).messages[0]!;
  await core.getMessage(ppl.id);
  assert.equal(core.store.getSummary(ppl.id)!.tracking?.url, 'https://www.ppl.cz/vyhledat-zasilku?shipmentId=40123456789');
});
