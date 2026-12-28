/** Synchronization of guidelines, rules and shared account settings between computers via a folder. */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmailCore, DEFAULT_SETTINGS, DEFAULT_AI_POLICY } from '../core/core.js';
import { MemorySecretStore } from '../core/secrets.js';
import { SyncService, SYNC_DIR } from '../core/sync.js';
import { RemoteImageStore } from '../core/remote-images.js';
import type { Account } from '../core/types.js';

let root: string;
let shared: string;
type Pc = { core: EmailCore; sync: SyncService; acc: (email: string) => string };
let pcs: Pc[] = [];

/** One "computer": its own data dir, accounts (own ids, same e-mails), sync to the shared folder. */
async function computer(name: string, emails: string[]): Promise<Pc> {
  const core = new EmailCore({ dataDir: join(root, name), secrets: new MemorySecretStore() });
  for (const email of emails) {
    const a: Account = {
      id: `acc_${name}_${email.split('@')[0]}`,
      name: email,
      email,
      displayName: '',
      imap: { host: 'x', port: 993, secure: true, user: email },
      smtp: { host: 'x', port: 465, secure: true, user: email },
      signature: '',
      syncEnabled: false,
      settings: { ...DEFAULT_SETTINGS },
      aiPolicy: { ...DEFAULT_AI_POLICY },
      createdAt: new Date().toISOString(),
    };
    core.store.saveAccount(a);
  }
  const sync = new SyncService(core, { pollMs: 60_000 });
  const pc = { core, sync, acc: (email: string) => core.listAccounts().find((a) => a.email === email)!.id };
  pcs.push(pc);
  await sync.configure({ folder: shared, deviceName: name });
  return pc;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'emailapp-sync-'));
  shared = join(root, 'nas');
  mkdirSync(shared);
});

afterEach(async () => {
  for (const p of pcs) {
    p.sync.stop();
    await p.core.close();
  }
  pcs = [];
  rmSync(root, { recursive: true, force: true });
});

test('an unreachable shared folder never blocks the app and is not hammered', async () => {
  const a = await computer('a', ['x@firma.cz']);
  let down = false;
  let calls = 0;
  /** Like a disconnected network drive: every call hangs for a while, then fails. */
  const gone = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 300));
    throw Object.assign(new Error('network path not found'), { code: 'UNKNOWN' });
  };
  const wrap = <F extends (...x: never[]) => unknown>(f: F) => ((...x: never[]) => (down ? gone() : f(...x))) as unknown as F;
  const fs = { mkdir: wrap(fsp.mkdir), readdir: wrap(fsp.readdir), readFile: wrap(fsp.readFile), rename: wrap(fsp.rename), stat: wrap(fsp.stat), writeFile: wrap(fsp.writeFile) };
  a.sync.stop();
  const s = new SyncService(a.core, { pollMs: 20, fs });
  a.sync = s;
  await s.syncNow();
  down = true;
  s.start();
  // The event loop keeps running while the drive hangs.
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  await new Promise((r) => setTimeout(r, 1200));
  clearInterval(beat);
  assert.ok(longest < 200, `event loop blocked for ${Math.round(longest)} ms`);
  assert.ok(calls >= 1 && calls <= 3, `${calls} calls to a dead folder`);
  assert.match(s.getStatus().lastError ?? '', /network path/);
  // Back online: a change made meanwhile is written.
  down = false;
  a.core.playbook.createGuideline({ title: 'Offline', body: 'x', scope: 'global', scopeValue: null }, 'vy');
  assert.equal((await s.syncNow()).wrote, true);
  assert.equal(s.getStatus().lastError, null);
});

const tick = () => new Promise((r) => setTimeout(r, 5));

test('a rule and a guideline from one computer reach the other, mapped to its own account', async () => {
  const a = await computer('notebook', ['jakub@firma.cz', 'soukrome@seznam.cz']);
  const b = await computer('kancelar', ['soukrome@seznam.cz', 'jakub@firma.cz']);
  const rule = a.core.playbook.createRule(
    { name: 'Faktury', accountId: a.acc('jakub@firma.cz'), match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'faktura' }], actions: [{ type: 'flag' }] },
    'vy',
  );
  a.core.playbook.createGuideline({ title: 'Tón', body: 'Vykej.', scope: 'account', scopeValue: a.acc('soukrome@seznam.cz') }, 'vy');
  await a.sync.syncNow();
  const r = await b.sync.syncNow();
  assert.deepEqual(r.changed.sort(), ['přidán pokyn „Tón“', 'přidáno pravidlo „Faktury“']);
  const br = b.core.playbook.listRules()[0]!;
  assert.equal(br.uid, rule.uid);
  assert.equal(br.accountId, b.acc('jakub@firma.cz'));
  assert.equal(br.updatedBy, 'synchronizace (notebook)');
  assert.equal(b.core.playbook.listGuidelines()[0]!.scopeValue, b.acc('soukrome@seznam.cz'));
  assert.deepEqual(b.sync.getStatus().devices.map((d) => d.deviceName), ['notebook']);
  assert.equal(readdirSync(join(shared, SYNC_DIR)).filter((f) => f.endsWith('.json')).length, 2, 'one file per computer');

  // Nothing bounces back.
  assert.deepEqual((await a.sync.syncNow()).changed, []);
  assert.deepEqual((await b.sync.syncNow()).changed, []);
  assert.equal((await b.sync.syncNow()).wrote, false);
});

test('edits and deletions travel both ways; the newer change wins', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const g = a.core.playbook.createGuideline({ title: 'Podpis', body: 'Jakub', scope: 'global', scopeValue: null }, 'vy');
  const rule = a.core.playbook.createRule({ name: 'Newsletter', accountId: null, match: 'all', conditions: [{ field: 'from', op: 'ends_with', value: '@shop.cz' }], actions: [{ type: 'mark_read' }] }, 'vy');
  await a.sync.syncNow();
  await b.sync.syncNow();

  await tick();
  const bRule = b.core.playbook.getByUid('rule', rule.uid)!;
  b.core.playbook.updateRule(bRule.id, { actions: [{ type: 'move', folder: 'archive' }] }, 'vy');
  await b.sync.syncNow();
  assert.deepEqual(await a.sync.syncNow().then((r) => r.changed), ['upraveno pravidlo „Newsletter“']);
  assert.deepEqual(a.core.playbook.getRule(rule.id)!.actions, [{ type: 'move', folder: 'archive' }]);

  // Both edit the guideline; the later edit wins on both.
  await tick();
  a.core.playbook.updateGuideline(g.id, { body: 'Jakub L.' }, 'vy');
  await tick();
  const bg = b.core.playbook.getByUid('guideline', g.uid)!;
  b.core.playbook.updateGuideline(bg.id, { body: 'Jakub Loudát' }, 'vy');
  await a.sync.syncNow();
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.core.playbook.getGuideline(g.id)!.body, 'Jakub Loudát');
  assert.equal(b.core.playbook.getByUid('guideline', g.uid)!.body, 'Jakub Loudát');

  // Deleted on A → deleted on B, and it does not come back.
  await tick();
  a.core.playbook.deleteRule(rule.id, 'vy');
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['smazáno pravidlo „Newsletter“']);
  assert.equal(b.core.playbook.listRules().length, 0);
  await a.sync.syncNow();
  assert.equal(a.core.playbook.listRules().length, 0);
  assert.equal(b.core.playbook.listHistory('rule', bRule.id)[0]!.snapshot, null, 'the deletion is in the history');
});

test('AI permissions and signatures follow the e-mail address; servers and passwords do not', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  await a.core.updateAccount(a.acc('x@firma.cz'), { signature: 'Jakub', aiPolicy: { level: 'send_with_approval' }, settings: { trashRetentionDays: 30, initialSyncDays: 7 } });
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['nastavení účtu x@firma.cz']);
  const acc = b.core.getAccount(b.acc('x@firma.cz'));
  assert.equal(acc.signature, 'Jakub');
  assert.equal(acc.aiPolicy.level, 'send_with_approval');
  assert.equal(acc.settings.trashRetentionDays, 30);
  assert.equal(acc.settings.initialSyncDays, DEFAULT_SETTINGS.initialSyncDays, 'per-computer sync settings stay');
  assert.deepEqual((await a.sync.syncNow()).changed, []);
});

test('a computer joining later: same items created separately are merged, its own are shared', async () => {
  const a = await computer('a', ['x@firma.cz']);
  a.core.playbook.createRule({ name: 'Spam', accountId: null, match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'viagra' }], actions: [{ type: 'move', folder: 'junk' }] }, 'vy');
  await a.sync.syncNow();
  // B already had the same rule (made by hand) and one of its own, plus an account A does not have.
  const core = new EmailCore({ dataDir: join(root, 'b'), secrets: new MemorySecretStore() });
  core.playbook.createRule({ name: 'Spam', accountId: null, match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'viagra' }], actions: [{ type: 'move', folder: 'junk' }] }, 'vy');
  core.playbook.createGuideline({ title: 'Jazyk', body: 'Česky.', scope: 'global', scopeValue: null }, 'vy');
  await core.close();
  const b = await computer('b', ['x@firma.cz', 'jen-b@firma.cz']);
  b.core.playbook.createRule({ name: 'Jen B', accountId: b.acc('jen-b@firma.cz'), match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'b' }], actions: [{ type: 'flag' }] }, 'vy');
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(b.core.playbook.listRules().filter((r) => r.name === 'Spam').length, 1);
  assert.deepEqual(a.core.playbook.listRules().map((r) => r.name), ['Spam'], 'a rule for an account A does not have stays on B');
  assert.deepEqual(a.core.playbook.listGuidelines().map((g) => g.title), ['Jazyk']);
});

test('notes travel too: todo ticked off on one computer, deleted on another', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const accA = a.acc('x@firma.cz');
  const accB = b.acc('x@firma.cz');
  a.core.ai.setAnnotation(accA, 'thread', '<root@firma.cz>', { summary: 'Nabídka', todo: 'Odpovědět', priority: 'high', remindAt: '2026-12-02T08:00:00.000Z' }, 'claude-code');
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['poznámky: 1 nová nebo upravená']);
  const nb = b.core.ai.getAnnotation(accB, 'thread', '<root@firma.cz>')!;
  assert.equal(nb.todo, 'Odpovědět');
  assert.equal(nb.remindAt, '2026-12-02T08:00:00.000Z');

  await tick();
  b.core.ai.setAnnotation(accB, 'thread', '<root@firma.cz>', { todoDoneAt: new Date().toISOString() }, 'desktop');
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.ok(a.core.ai.getAnnotation(accA, 'thread', '<root@firma.cz>')!.todoDoneAt, 'ticked off on A too');
  assert.deepEqual((await b.sync.syncNow()).changed, [], 'nothing bounces');

  await tick();
  a.core.ai.setAnnotation(accA, 'thread', '<root@firma.cz>', { summary: null, todo: null, priority: null, remindAt: null }, 'desktop');
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['smazané poznámky: 1']);
  assert.equal(b.core.ai.getAnnotation(accB, 'thread', '<root@firma.cz>'), undefined);
  await a.sync.syncNow();
  assert.equal(a.core.ai.getAnnotation(accA, 'thread', '<root@firma.cz>'), undefined, 'does not come back');
});

test('reminders: due once per computer; a new time or a new todo starts over', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const acc = a.acc('x@firma.cz');
  const ai = a.core.ai;
  ai.setAnnotation(acc, 'thread', 't1', { todo: 'Zavolat', remindAt: '2020-01-01T08:00:00.000Z' }, 'desktop');
  ai.setAnnotation(acc, 'thread', 't2', { todo: 'Později', remindAt: '2999-01-01T08:00:00.000Z' }, 'desktop');
  assert.deepEqual(ai.dueReminders().map((x) => x.key), ['t1']);
  ai.markReminded(acc, 'thread', 't1');
  assert.deepEqual(ai.dueReminders(), []);
  ai.setAnnotation(acc, 'thread', 't1', { notes: 'jen poznámka' }, 'desktop');
  assert.deepEqual(ai.dueReminders(), [], 'other edits keep it shown');
  ai.setAnnotation(acc, 'thread', 't1', { remindAt: '2020-01-02T08:00:00.000Z' }, 'desktop');
  assert.deepEqual(ai.dueReminders().map((x) => x.key), ['t1'], 'moved reminder shows again');

  ai.setAnnotation(acc, 'thread', 't1', { todoDoneAt: '2026-12-01T10:00:00.000Z' }, 'desktop');
  assert.equal(ai.listAnnotations({ hasTodo: true }).length, 1, 'only t2 is open');
  ai.setAnnotation(acc, 'thread', 't1', { todo: 'Zavolat znovu' }, 'desktop');
  assert.equal(ai.getAnnotation(acc, 'thread', 't1')!.todoDoneAt, null, 'a new todo is open again');
  assert.deepEqual(a.core.notesOverview('todo').counts, { all: 2, todo: 2, reminders: 2, due: 1, important: 0 });
});

test('remote images: allowed per message or sender, shared, and a withdrawal travels too', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const news = { id: 1, messageId: '<bf@alza.cz>', from: { address: 'News@Alza.cz' } };
  const other = { id: 2, messageId: '<x@alza.cz>', from: { address: 'news@alza.cz' } };
  assert.deepEqual(a.core.remoteImages.permission(news), { message: false, sender: false });
  a.core.remoteImages.set(RemoteImageStore.messageKey(news), true);
  a.core.remoteImages.set(RemoteImageStore.messageKey({ id: 7, messageId: null }), true);
  assert.deepEqual(a.core.remoteImages.permission(news), { message: true, sender: false });
  assert.deepEqual(a.core.remoteImages.permission(other), { message: false, sender: false });
  a.core.remoteImages.set(RemoteImageStore.senderKey('news@alza.cz'), true);
  assert.equal(a.core.remoteImages.permission(other).sender, true, 'sender match ignores case');

  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['vzdálené obrázky: 2 změn']);
  // ids differ on the other computer; Message-ID and address do not
  assert.deepEqual(b.core.remoteImages.permission({ ...news, id: 99 }), { message: true, sender: true });
  assert.equal(b.core.remoteImages.list().some((e) => e.key.startsWith('local:')), false, 'local-only entries stay home');

  await tick();
  b.core.remoteImages.set(RemoteImageStore.senderKey('news@alza.cz'), false);
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.core.remoteImages.permission(other).sender, false, 'withdrawn on A too');
  assert.deepEqual((await b.sync.syncNow()).changed, [], 'nothing bounces');
});

test('own sender pictures travel between computers; a removal too', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  a.core.avatars.updateSettings({ autoLogos: false });
  b.core.avatars.updateSettings({ autoLogos: false });
  a.core.setAvatar('domain', 'jana@firma.cz', PNG);
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['obrázky odesílatelů: 1 změna']);
  assert.equal(b.core.avatars.forAddresses(['petr@firma.cz'])['petr@firma.cz'], PNG);
  await tick();
  b.core.setAvatar('domain', 'petr@firma.cz', null);
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(a.core.avatars.forAddresses(['jana@firma.cz'])['jana@firma.cz'], null, 'removed on A too');
  assert.deepEqual((await b.sync.syncNow()).changed, [], 'nothing bounces');
});

test('accounts travel sealed with the sync password; the other computer adds only the ones picked', async () => {
  const a = await computer('notebook', ['jakub@firma.cz', 'soukrome@seznam.cz']);
  const b = await computer('kancelar', []);
  await a.core.updateAccount(a.acc('jakub@firma.cz'), { imapPassword: 'tajne-imap', smtpPassword: 'tajne-smtp', signature: 'Jakub' });

  // Without a password nothing about servers or passwords reaches the folder.
  await a.sync.syncNow();
  const raw = () => readdirSync(join(shared, SYNC_DIR)).map((f) => readFileSync(join(shared, SYNC_DIR, f), 'utf8')).join('\n');
  assert.equal(raw().includes('tajne-imap'), false);
  await b.sync.syncNow();
  assert.deepEqual(b.sync.getStatus().vault, { password: false, passwordCode: null, offered: [], locked: [] });

  await a.sync.setPassword('spravne-heslo');
  assert.equal(raw().includes('tajne-imap'), false, 'sealed, not in plain text');
  assert.equal(raw().includes('x:993') || raw().includes('"host"'), false, 'servers sealed too');
  await b.sync.syncNow();
  assert.deepEqual(b.sync.getStatus().vault.locked, ['notebook'], 'no password here: locked');

  await b.sync.setPassword('spatne-heslo');
  assert.deepEqual(b.sync.getStatus().vault.locked, ['notebook'], 'wrong password: locked');
  assert.notEqual(b.sync.getStatus().vault.passwordCode, a.sync.getStatus().vault.passwordCode, 'different code for a different password');
  assert.deepEqual(b.sync.getStatus().vault.offered, []);

  await b.sync.setPassword('spravne-heslo');
  const st = b.sync.getStatus().vault;
  assert.match(st.passwordCode ?? '', /^[0-9A-F]{3}-[0-9A-F]{3}$/);
  assert.equal(st.passwordCode, a.sync.getStatus().vault.passwordCode, 'same password, same code');
  assert.deepEqual(st.locked, []);
  assert.deepEqual(st.offered.map((o) => [o.email, o.deviceName]).sort(), [['jakub@firma.cz', 'notebook'], ['soukrome@seznam.cz', 'notebook']]);

  const r = await b.sync.addSharedAccounts(['jakub@firma.cz']);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(b.core.listAccounts().map((x) => x.email), ['jakub@firma.cz'], 'only the picked one');
  const id = b.acc('jakub@firma.cz');
  assert.deepEqual(await b.core.accountPasswords(id), { imap: 'tajne-imap', smtp: 'tajne-smtp' });
  assert.equal(b.core.getAccount(id).imap.host, 'x');
  assert.equal(b.core.getAccount(id).signature, 'Jakub');
  assert.deepEqual(b.sync.getStatus().vault.offered.map((o) => o.email), ['soukrome@seznam.cz'], 'the other one stays on offer');

  // The vault is rewritten only when something in it changes.
  assert.equal((await a.sync.syncNow()).wrote, false);
});

test('keyboard shortcuts travel between computers; the newest set wins, a reset too', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  a.core.setShortcuts({ archive: ['e', 'Ctrl+E'], junk: [] });
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['klávesové zkratky']);
  assert.deepEqual(b.core.shortcuts.get().bindings, { archive: ['e', 'Ctrl+E'], junk: [] });

  await tick();
  b.core.setShortcuts({});
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.deepEqual(a.core.shortcuts.get().bindings, {}, 'reset to defaults travels');
  assert.deepEqual((await b.sync.syncNow()).changed, [], 'nothing bounces');
});

test('unsubscribes travel: what became of them, not the request or its link; a forgotten one too', async () => {
  const a = await computer('a', ['x@firma.cz', 'jen-a@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const state = (p: Pc) => p.core.store.listUnsubscribed().filter((u) => !u.deleted).map((u) => [u.accountId, u.address, u.deleted ? '' : u.state]);
  const ax = a.acc('x@firma.cz');
  const bx = b.acc('x@firma.cz');
  a.core.store.saveUnsubscribed(ax, 'News@Shop.cz', { method: 'page', state: 'pending', target: 'https://shop.cz/u?token=tajne', detail: '' });
  a.core.store.saveUnsubscribed(ax, 'mail@nl.cz', { method: 'mail', state: 'pending', target: 'leave@nl.cz', detail: '' });
  a.core.store.saveUnsubscribed(a.acc('jen-a@firma.cz'), 'news@shop.cz', { method: 'oneClick', state: 'done', target: 'https://shop.cz/1', detail: 'HTTP 200' });
  await a.sync.syncNow();
  const file = readFileSync(join(shared, SYNC_DIR, `${a.sync.settings().deviceId}.json`), 'utf8');
  assert.doesNotMatch(file, /tajne|https:\/\/shop/, 'links stay home');
  assert.deepEqual((await b.sync.syncNow()).changed, ['odhlášené odběry: 2 změn']);
  assert.deepEqual(state(b), [[bx, 'mail@nl.cz', 'pending'], [bx, 'news@shop.cz', 'pending']]);
  assert.deepEqual((await b.sync.syncNow()).changed, [], 'nothing bounces');
  assert.equal((await b.sync.syncNow()).wrote, false);

  // Finished on the other computer: on the page, and by sending the message.
  await tick();
  b.core.store.finishUnsubscribed(bx, 'news@shop.cz');
  assert.equal(b.core.store.finishUnsubscribedByMail(bx, ['Leave@nl.cz']), true);
  assert.equal(b.core.store.finishUnsubscribedByMail(bx, ['leave@nl.cz']), false);
  await b.sync.syncNow();
  assert.deepEqual((await a.sync.syncNow()).changed, ['odhlášené odběry: 2 změn']);
  assert.deepEqual(state(a).filter((x) => x[0] === ax), [[ax, 'mail@nl.cz', 'done'], [ax, 'news@shop.cz', 'done']]);

  // Forgotten on A: gone on B, and B does not bring it back.
  await tick();
  a.core.store.forgetUnsubscribed(ax, 'news@shop.cz');
  await a.sync.syncNow();
  assert.deepEqual((await b.sync.syncNow()).changed, ['odhlášené odběry: 1 změna']);
  assert.deepEqual(state(b), [[bx, 'mail@nl.cz', 'done']]);
  assert.deepEqual((await a.sync.syncNow()).changed, []);
  assert.deepEqual((await b.sync.syncNow()).changed, []);
  // Versions before this one would take an unknown tombstone for a deleted rule.
  assert.deepEqual(a.sync.snapshot().tombstones, []);

  // Unsubscribed again later: that counts more than the forgetting.
  await tick();
  b.core.store.saveUnsubscribed(bx, 'news@shop.cz', { method: 'oneClick', state: 'done', target: 'https://shop.cz/1', detail: 'HTTP 200' });
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.ok(state(a).some((x) => x[0] === ax && x[1] === 'news@shop.cz' && x[2] === 'done'));
  assert.equal(b.core.store.listUnsubscribed().filter((u) => u.address === 'news@shop.cz').length, 1, 'no tombstone left beside it');
});

test('unsubscribing is shared by itself, and a file from an older version without the list is fine', async () => {
  const a = await computer('a', ['x@firma.cz']);
  const b = await computer('b', ['x@firma.cz']);
  const ax = a.acc('x@firma.cz');
  a.core.store.saveUnsubscribed(ax, 'news@shop.cz', { method: 'page', state: 'done', target: '', detail: '' });
  a.core.emit('change', a.core.store.recordChange('message.updated', ax, 1, { unsubscribed: true }));
  // Shared after the 1.5 s debounce, without asking for a run.
  const deadline = Date.now() + 8000;
  const mine = () => readFileSync(join(shared, SYNC_DIR, `${a.sync.settings().deviceId}.json`), 'utf8');
  while (!mine().includes('news@shop.cz') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  assert.match(mine(), /news@shop\.cz/);

  const old = JSON.parse(mine()) as Record<string, unknown>;
  delete old['unsubscribes'];
  await fsp.writeFile(join(shared, SYNC_DIR, 'stary.json'), JSON.stringify({ ...old, deviceId: 'stary', deviceName: 'stary' }));
  assert.deepEqual((await b.sync.syncNow()).changed, ['odhlášené odběry: 1 změna']);
});
