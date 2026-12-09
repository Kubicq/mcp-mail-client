/** Building HTML messages: text → HTML, where the signature goes, signatures taken from sent mail. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSignatureHtml, htmlBody, htmlToText, plainSignature, splitQuote, textToHtml, withSignature } from '../core/smtp/compose.js';
import type { Account } from '../core/types.js';

const account = (over: { signature?: string; signatureHtml?: string; messageFormat?: 'html' | 'text' } = {}) =>
  ({
    email: 'ja@example.com',
    signature: over.signature ?? '',
    settings: { signatureHtml: over.signatureHtml, messageFormat: over.messageFormat },
  }) as unknown as Account;

const reply = 'Na tom pracuji.\n\nDne 27. 11. 2026 7:42:53 oldrich.hes@globis.cz napsal(a):\n> Dobrý den,\n> pošlete <cenu> & termín.\n> > starší';

test('text → HTML: escaping, line breaks, links, nested quotes', () => {
  const h = textToHtml('a < b & c\nviz https://x.cz/a?b=1.\n> citace\n> > hlubší');
  assert.match(h, /a &lt; b &amp; c<br>/);
  assert.match(h, /<a href="https:\/\/x\.cz\/a\?b=1">https:\/\/x\.cz\/a\?b=1<\/a>\./);
  assert.equal((h.match(/<blockquote/g) ?? []).length, 2);
  assert.match(textToHtml('napište na ja@x.cz'), /<a href="mailto:ja@x\.cz">ja@x\.cz<\/a>/);
});

test('reply text splits into the new text and the quoted original', () => {
  const { body, quote } = splitQuote(reply);
  assert.equal(body, 'Na tom pracuji.');
  assert.match(quote, /^Dne 27\. 11\. 2026 .*napsal\(a\):\n> Dobrý den,/);
  assert.deepEqual(splitQuote('Jen text\n\nbez citace'), { body: 'Jen text\n\nbez citace', quote: '' });
  // a ">" line in the middle of normal text is not a quote block
  assert.equal(splitQuote('a\n\n> b\nc').quote, '');
});

test('the signature goes between the new text and the quote, in text and in HTML', () => {
  const acc = account({ signatureHtml: '<b>Jakub</b><br>JL Creative Studio' });
  const text = withSignature(reply, acc, undefined)!;
  assert.match(text, /^Na tom pracuji\.\n\n-- \nJakub\nJL Creative Studio\n\nDne 27\. 11\./);
  const html = htmlBody({ text: reply }, acc)!;
  const iSig = html.indexOf('<b>Jakub</b>');
  const iQuote = html.indexOf('napsal(a):');
  assert.ok(html.indexOf('Na tom pracuji.') < iSig && iSig < iQuote, html);
  assert.match(html, /pošlete &lt;cenu&gt; &amp; termín\./);
});

test('message format text sends no HTML; includeSignature false leaves it out', () => {
  assert.equal(htmlBody({ text: 'Ahoj' }, account({ messageFormat: 'text' })), undefined);
  const html = htmlBody({ text: 'Ahoj', includeSignature: false }, account({ signatureHtml: '<b>Podpis</b>' }))!;
  assert.doesNotMatch(html, /Podpis/);
  assert.equal(withSignature('Ahoj', account({ signature: 'Jakub' }), false), 'Ahoj');
});

test('plain signature: the text one wins, else the HTML one as text', () => {
  assert.equal(plainSignature(account({ signature: 'Jakub', signatureHtml: '<b>X</b>' })), 'Jakub');
  assert.equal(plainSignature(account({ signatureHtml: '<p>Jakub Loudát<br>JL&nbsp;Creative</p><p><img src="x" alt="Logo"></p>' })), 'Jakub Loudát\nJL Creative');
  assert.equal(htmlToText('<table><tr><td>a</td></tr><tr><td>b &amp; c</td></tr></table>'), 'a\nb & c');
});

test('signature block is taken out of a sent Thunderbird / Gmail message', () => {
  const tb =
    '<p>Dobrý den,</p><div class="moz-signature"><table><tbody><tr><td><div>Jakub</div><img src="https://x.cz/logo.png" alt="Logo"></td></tr></tbody></table></div><div class="moz-cite-prefix">Dne …</div><blockquote>x</blockquote>';
  assert.equal(extractSignatureHtml(tb), '<table><tbody><tr><td><div>Jakub</div><img src="https://x.cz/logo.png" alt="Logo"></td></tr></tbody></table>');
  assert.equal(extractSignatureHtml('<div dir="ltr" class="gmail_signature" data-x="1"><div>Pavel</div></div>'), '<div>Pavel</div>');
  assert.equal(extractSignatureHtml('<p>Bez podpisu</p>'), null);
});

test('receipts: read receipt adds Disposition-Notification-To, delivery receipt sends DSN', async () => {
  const { buildRaw, smtpSend } = await import('../core/smtp/compose.js');
  const { SMTPServer } = await import('smtp-server');
  const acc = { ...account(), id: 'a', name: 'Já', displayName: 'Já' } as unknown as Account;
  const withReceipt = (await buildRaw(acc, { to: ['x@y.cz'], subject: 's', text: 't', requestReadReceipt: true })).wire.toString();
  assert.match(withReceipt, /^Disposition-Notification-To: ja@example\.com\r?$/m);
  const without = (await buildRaw(acc, { to: ['x@y.cz'], subject: 's', text: 't' })).wire.toString();
  assert.doesNotMatch(without, /Disposition-Notification-To/i);

  const seen: { ret?: unknown; notify?: unknown }[] = [];
  const server = new SMTPServer({
    hideDSN: false,
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onAuth: (_a, _s, cb) => cb(null, { user: 'u' }),
    onRcptTo: (addr, session, cb) => {
      seen.push({ ret: (session.envelope as { dsn?: { ret?: unknown } }).dsn?.ret, notify: (addr as { dsn?: { notify?: unknown } }).dsn?.notify });
      cb();
    },
    onData: (s, _session, cb) => (s.resume(), s.on('end', () => cb())),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.server.address() as { port: number }).port;
  const smtpAcc = { ...acc, smtp: { host: '127.0.0.1', port, secure: false, user: 'u' } } as unknown as Account;
  try {
    const raw = Buffer.from('Subject: x\r\n\r\nx');
    await smtpSend(smtpAcc, 'p', raw, { from: 'ja@example.com', to: ['x@y.cz'] }, { deliveryReceipt: true, envid: 'id1' });
    await smtpSend(smtpAcc, 'p', raw, { from: 'ja@example.com', to: ['x@y.cz'] });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  assert.equal(seen[0]!.ret, 'HDRS');
  assert.deepEqual(seen[0]!.notify, ['SUCCESS', 'FAILURE', 'DELAY']);
  assert.equal(seen[1]!.notify, undefined);
});
