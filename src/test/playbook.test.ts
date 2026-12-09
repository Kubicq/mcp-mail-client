/** Playbook: guidelines, rules engine on new mail, dry runs, history, and AI proposals over MCP. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import { decideProposal } from '../core/agent.js';
import { contactMatches, ruleMatches, validateRule, type MatchableMessage } from '../core/playbook.js';
import { mailFixture, msg } from './fixtures.js';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeUnique } from '../core/core.js';

let fx: Awaited<ReturnType<typeof mailFixture>>;

const m = (o: Partial<MatchableMessage>): MatchableMessage => ({ from: null, to: [], cc: [], subject: '', text: '', hasAttachments: false, ...o });

before(async () => {
  fx = await mailFixture(11643, 11625);
  // Mail that exists before the first sync = an import: rules must not touch it.
  await fx.inject(msg({ id: 'old@news.cz', from: 'Novinky <info@news.cz>', subject: 'Starý newsletter', body: 'Akce', date: 'Mon, 23 Nov 2026 08:00:00 +0100' }));
  await fx.inject(msg({ id: 'q1@firma.cz', from: 'Jana <jana@firma.cz>', subject: 'Poptávka 3D tisku', body: 'Dobrý den, prosím o nacenění.', date: 'Tue, 24 Nov 2026 08:00:00 +0100' }));
  await fx.core.sync();
});

after(async () => {
  await fx?.close();
});

test('matching is case/diacritics-insensitive; domains via ends_with; contact scopes', () => {
  const a = m({ from: { name: 'Žluťoučký Kůň', address: 'kun@Stáj.cz' }, subject: 'POPTÁVKA 3D tisku' });
  assert.ok(ruleMatches({ match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'poptavka' }] }, a));
  assert.ok(ruleMatches({ match: 'all', conditions: [{ field: 'from', op: 'ends_with', value: '@staj.cz' }] }, a));
  assert.ok(ruleMatches({ match: 'all', conditions: [{ field: 'from', op: 'contains', value: 'zlutoucky' }] }, a));
  assert.ok(!ruleMatches({ match: 'all', conditions: [{ field: 'from', op: 'ends_with', value: '@staj.cz' }, { field: 'has_attachment', op: 'is', value: 'yes' }] }, a));
  assert.ok(ruleMatches({ match: 'any', conditions: [{ field: 'from', op: 'ends_with', value: '@staj.cz' }, { field: 'has_attachment', op: 'is', value: 'yes' }] }, a));
  assert.ok(contactMatches('@plusmodel.cz', 'pavel@plusmodel.cz'));
  assert.ok(!contactMatches('@plusmodel.cz', 'pavel@plusmodel.cz.evil.com'));
  assert.ok(contactMatches('Jana@Firma.cz', 'jana@firma.cz'));
});

test('rule validation keeps actions to a closed whitelist', () => {
  const err = validateRule({ name: 'x', match: 'all', conditions: [{ field: 'from', op: 'contains', value: 'a' }], actions: [{ type: 'forward', to: 'evil@x.cz' } as never] });
  assert.match(err.join(), /type must be move, mark_read, flag, tag or save_attachments/);
  const save = (folder: string, ext?: string) =>
    validateRule({ name: 'x', match: 'all', conditions: [{ field: 'from', op: 'contains', value: 'a' }], actions: [{ type: 'save_attachments', folder, ext }] }).join();
  assert.equal(save('P:\\Faktury-Kovošrot', 'pdf'), '');
  assert.equal(save('P:/Faktury-Kovošrot'), '');
  assert.equal(save('\\\\nas\\faktury'), '');
  assert.match(save('Faktury'), /full folder path/);
  assert.match(save('P:\\Faktury', 'pdf, exe'), /never saved \(exe\)/);
  assert.match(validateRule({ name: 'x', match: 'all', conditions: [], actions: [{ type: 'flag' }] }).join(), /at least one condition/);
});

test('guideline versions are kept in history, also after delete', () => {
  const pb = fx.core.playbook;
  const g = pb.createGuideline({ title: 'Tón', body: 'Vykej.', scope: 'global', scopeValue: null }, 'vy');
  pb.updateGuideline(g.id, { body: 'Vykej, piš stručně.' }, 'vy');
  assert.equal(pb.getGuideline(g.id)!.version, 2);
  pb.deleteGuideline(g.id, 'vy');
  const h = pb.listHistory('guideline', g.id);
  assert.deepEqual(h.map((x) => x.version), [3, 2, 1]);
  assert.equal(h[0]!.snapshot, null);
  assert.equal((h[1]!.snapshot as { body: string }).body, 'Vykej, piš stručně.');
});

test('rules run on new inbox mail only (not on the initial import), with hit stats', async () => {
  const rule = fx.core.playbook.createRule(
    {
      name: 'Newslettery',
      accountId: null,
      match: 'all',
      conditions: [{ field: 'from', op: 'ends_with', value: '@news.cz' }],
      actions: [{ type: 'tag', tag: 'newsletter' }, { type: 'mark_read' }, { type: 'move', folder: 'archive' }],
    },
    'vy',
  );
  // Dry run sees the imported newsletter but changes nothing.
  const dry = fx.core.testRule(rule);
  assert.equal(dry.matched, 1);
  assert.equal(fx.core.search({ folder: 'archive' }).total, 0);

  await fx.inject(msg({ id: 'new@news.cz', from: 'Novinky <info@news.cz>', subject: 'Nový newsletter', body: 'Sleva', date: new Date().toUTCString() }));
  await fx.core.sync();
  await new Promise((r) => setTimeout(r, 1500)); // rules run right after the folder sync

  const archived = fx.core.search({ folder: 'archive' }).messages;
  assert.deepEqual(archived.map((x) => x.subject), ['Nový newsletter']);
  assert.deepEqual(archived[0]!.flags.keywords, ['newsletter']);
  assert.equal(archived[0]!.flags.seen, true);
  assert.equal(fx.core.search({ folder: 'inbox', subject: 'Starý newsletter' }).total, 1, 'imported mail untouched');
  const r = fx.core.playbook.getRule(rule.id)!;
  assert.equal(r.hits, 1);
  assert.ok(r.lastHitAt);
  assert.ok(fx.core.ai.listAudit({ limit: 10 }).some((e) => e.client.includes('Newslettery') && e.action === 'move'));

  // The user can apply it to what is already in the inbox.
  const run = await fx.core.runRuleOnInbox(rule.id);
  assert.equal(run.matched, 1);
  assert.equal(fx.core.search({ folder: 'archive' }).total, 2);
  fx.core.playbook.deleteRule(rule.id, 'vy');
});

test('MCP: guidelines reach the AI; changes only as proposals the user approves', async () => {
  const pb = fx.core.playbook;
  pb.createGuideline({ title: 'Styl', body: 'Odpovídej česky a vykej.', scope: 'global', scopeValue: null }, 'vy');
  pb.createGuideline({ title: 'Firma', body: 'Jana je VIP, odpovídej do hodiny.', scope: 'contact', scopeValue: '@firma.cz' }, 'vy');
  pb.createGuideline({ title: 'Vypnuto', body: 'TAJNE', scope: 'global', scopeValue: null, enabled: false }, 'vy');

  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(fx.core).connect(a);
  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    if (r.isError) throw new Error(r.content[0]!.text);
    return JSON.parse(r.content[0]!.text);
  };

  const instr = client.getInstructions() ?? '';
  assert.match(instr, /Odpovídej česky a vykej/);
  assert.match(instr, /Contact-specific guidelines exist for: @firma\.cz/);
  assert.doesNotMatch(instr, /TAJNE/, 'disabled guidelines are not sent');

  const q = (await call('search_messages', { text: 'poptavka' })).messages[0];
  const msgOut = await call('get_message', { message_id: q.id });
  assert.deepEqual(msgOut.guidelines.map((g: { title: string }) => g.title), ['Firma']);

  const dry = await call('test_rule', { conditions: [{ field: 'subject', op: 'contains', value: 'poptávka' }] });
  assert.equal(dry.matched, 1);

  const before = pb.listRules().length;
  const prop = await call('propose_rule', {
    op: 'create',
    name: 'Poptávky',
    conditions: [{ field: 'subject', op: 'contains', value: 'poptávka' }],
    actions: [{ type: 'flag' }, { type: 'tag', tag: 'poptavka' }],
    reason: 'Poptávky chodí často a chceš je mít označené.',
  });
  assert.equal(prop.status, 'pending_approval');
  assert.equal(pb.listRules().length, before, 'nothing applied before approval');

  // The schema itself refuses actions outside the whitelist.
  await assert.rejects(
    call('propose_rule', { op: 'create', name: 'x', conditions: [{ field: 'from', op: 'contains', value: 'a' }], actions: [{ type: 'forward', to: 'x@y.cz' }], reason: 'r' }),
  );

  const approved = decideProposal(fx.core, prop.proposalId, true);
  assert.equal(approved.status, 'approved');
  const created = pb.listRules().find((r) => r.name === 'Poptávky')!;
  assert.equal(created.updatedBy, 'vy (návrh od test-agent)');

  const g2 = await call('propose_guideline', { op: 'update', guideline_id: pb.listGuidelines().find((g) => g.title === 'Styl')!.id, body: 'Tykej.', reason: 'test' });
  decideProposal(fx.core, g2.proposalId, false);
  assert.equal(pb.listGuidelines().find((g) => g.title === 'Styl')!.body, 'Odpovídej česky a vykej.', 'rejected proposal changes nothing');
  assert.deepEqual((await call('list_proposals')).map((p: { status: string }) => p.status).sort(), ['approved', 'rejected']);
  await client.close();
});

test('one folder per special role: server flag wins, otherwise the first listed', async () => {
  const { assignSpecialUse } = await import('../core/imap/session.js');
  const flagged = assignSpecialUse([
    { path: 'Archiv', name: 'Archiv' },
    { path: 'Archive', name: 'Archive', specialUse: '\Archive', specialUseSource: 'extension' },
    { path: 'Junk', name: 'Junk', specialUse: '\Junk', specialUseSource: 'name' },
    { path: 'Nevyžádaná pošta', name: 'Nevyžádaná pošta' },
    { path: 'INBOX', name: 'INBOX' },
  ]);
  assert.equal(flagged.get('Archive'), 'archive');
  assert.equal(flagged.get('Archiv'), undefined);
  assert.equal(flagged.get('Junk'), 'junk');
  assert.equal(flagged.get('Nevyžádaná pošta'), undefined);
  assert.equal(flagged.get('INBOX'), 'inbox');
});

test('find all messages from an address or a domain (one-time bulk actions)', () => {
  const byAddress = fx.core.findFromSender({ value: 'jana@firma.cz', scope: 'address', where: 'all' });
  assert.equal(byAddress.count, 1);
  const byDomain = fx.core.findFromSender({ value: '@firma.cz', scope: 'domain', where: 'inbox' });
  assert.equal(byDomain.count, 1);
  assert.equal(fx.core.findFromSender({ value: '@irma.cz', scope: 'domain', where: 'all' }).count, 0);
});

test('trash retention: only messages longer in the Trash than N days are deleted', async () => {
  const core = fx.core;
  await fx.inject(msg({ id: 't-old@x.cz', from: 'a@x.cz', subject: 'Do koše starý', body: 'x', date: new Date().toUTCString() }));
  await fx.inject(msg({ id: 't-new@x.cz', from: 'a@x.cz', subject: 'Do koše nový', body: 'x', date: new Date().toUTCString() }));
  await core.sync();
  const ids = core.search({ subject: 'Do koše' }).messages.map((m) => m.id);
  await core.trash(ids);
  const old = core.search({ folder: 'trash', subject: 'starý' }).messages[0]!;
  // Pretend it went to the Trash 10 days ago.
  core.store.db.run('UPDATE messages SET folder_since = ? WHERE id = ?', [new Date(Date.now() - 10 * 86400_000).toISOString(), old.id]);

  assert.deepEqual(await core.purgeTrash(), [], 'off by default');
  await core.updateAccount(fx.account.id, { settings: { trashRetentionDays: 7 } });
  const r = await core.purgeTrash();
  assert.deepEqual(r, [{ accountId: fx.account.id, deleted: 1 }]);
  assert.deepEqual(core.search({ folder: 'trash' }).messages.map((m) => m.subject), ['Do koše nový']);
  assert.ok(core.ai.listAudit({ limit: 5 }).some((e) => e.client.includes('automatické mazání koše') && e.action === 'delete_permanently'));

  assert.equal(await core.emptyTrash(fx.account.id), 1);
  assert.equal(core.search({ folder: 'trash' }).total, 0);
});

test('habits: the user moving inbox mail is recorded; moving it back cancels it', async () => {
  const core = fx.core;
  await fx.inject(msg({ id: 'h1@shop.cz', from: 'Shop <news@shop.cz>', subject: 'Sleva', body: 'x', date: new Date().toUTCString() }));
  await core.sync();
  const id = core.search({ subject: 'Sleva' }).messages[0]!.id;
  const before = core.habits.stats().actions;
  let done = core.noteUserAction([id], { move: 'trash' });
  await core.trash([id]);
  done();
  assert.equal(core.habits.stats().actions, before + 1);
  // Restoring from the trash: the action was a mistake.
  done = core.noteUserAction([id], { move: 'inbox' });
  await core.move([id], 'inbox');
  done();
  assert.equal(core.habits.stats().actions, before);
});

const withPdf = (id: string, from: string, subject: string) => `From: ${from}
To: testuser@example.com
Subject: ${subject}
Message-ID: <${id}>
Date: ${new Date().toUTCString()}
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="XYZ"

--XYZ
Content-Type: text/plain; charset=utf-8

V příloze posíláme fakturu.
--XYZ
Content-Type: application/pdf; name="faktura 12/2026.pdf"
Content-Disposition: attachment; filename="faktura 12/2026.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJcOkw7zDtsOfCg==
--XYZ
Content-Type: application/octet-stream; name="setup.exe"
Content-Disposition: attachment; filename="setup.exe"
Content-Transfer-Encoding: base64

TVqQAAMAAAAEAAAA
--XYZ--
`;

test('a rule saves PDF attachments into a folder on disk (only where it exists, never twice, no programs)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faktury-'));
  try {
    const rule = fx.core.playbook.createRule(
      {
        name: 'Faktury Kovošrot na disk',
        accountId: null,
        match: 'all',
        conditions: [{ field: 'from', op: 'ends_with', value: '@kovosrot.eu' }],
        actions: [
          { type: 'save_attachments', folder: dir, ext: 'pdf' },
          { type: 'save_attachments', folder: join(dir, 'neexistuje'), ext: 'pdf' },
          { type: 'move', folder: 'archive' },
        ],
      },
      'vy',
    );
    await fx.inject(withPdf('f1@kovosrot.eu', 'Jan <elias@kovosrot.eu>', 'faktura nájem 12/2026'));
    await fx.core.sync();
    await new Promise((r) => setTimeout(r, 1500));
    const files = readdirSync(dir);
    assert.equal(files.length, 1, files.join());
    assert.deepEqual(files, ['faktura 12_2026.pdf']);
    assert.equal(readFileSync(join(dir, files[0]!)).subarray(0, 5).toString(), '%PDF-');
    assert.equal(fx.core.search({ folder: 'archive', subject: 'faktura nájem' }).total, 1, 'moved after saving');

    // Running the rule again does not make a copy of the same file.
    const id = fx.core.search({ folder: 'archive', subject: 'faktura nájem' }).messages[0]!.id;
    assert.deepEqual(await fx.core.saveAttachmentsByRules(id, [fx.core.playbook.getRule(rule.id)!]), []);
    assert.equal(readdirSync(dir).length, 1);

    // Older invoices already moved to the rule's folder: "Použít na Doručené" saves them too, and
    // says which folder this computer does not have.
    rmSync(join(dir, files[0]!));
    const run = await fx.core.runRuleOnInbox(rule.id);
    assert.equal(run.saved, 1);
    assert.equal(run.savedFrom, 1);
    assert.deepEqual(run.missingFolders, [join(dir, 'neexistuje')]);
    assert.deepEqual(readdirSync(dir), ['faktura 12_2026.pdf']);
    assert.equal(fx.core.search({ folder: 'archive', subject: 'faktura nájem' }).total, 1, 'left where it was');
    fx.core.playbook.deleteRule(rule.id, 'vy');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saving to disk never overwrites: same content skipped, other content numbered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unique-'));
  try {
    assert.equal(await writeUnique(dir, 'a.pdf', Buffer.from('1')), join(dir, 'a.pdf'));
    assert.equal(await writeUnique(dir, 'a.pdf', Buffer.from('1')), null);
    assert.equal(await writeUnique(dir, 'a.pdf', Buffer.from('2')), join(dir, 'a (2).pdf'));
    assert.equal(await writeUnique(dir, '..\\..\\x:y?.pdf', Buffer.from('3')), join(dir, '_.._x_y_.pdf'));
    writeFileSync(join(dir, 'b.pdf'), 'old');
    assert.equal(await writeUnique(dir, 'b.pdf', Buffer.from('new')), join(dir, 'b (2).pdf'));
    assert.equal(readFileSync(join(dir, 'b.pdf'), 'utf8'), 'old');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
