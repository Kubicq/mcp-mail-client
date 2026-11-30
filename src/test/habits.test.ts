/** Habits: recording the user's actions and the rules suggested from them. Pure database, no servers. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../core/db/database.js';
import { HabitStore, type RecordedAction } from '../core/habits.js';
import type { Rule } from '../core/playbook.js';

const NOW = '2026-11-30T12:00:00.000Z';
const ago = (days: number) => new Date(Date.parse(NOW) - days * 86400_000).toISOString();

let db: Database;
let h: HabitStore;
let nextMsg = 1;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  h = new HabitStore(db);
  nextMsg = 1;
  for (const [id, path, su] of [
    [1, 'INBOX', 'inbox'],
    [2, 'Trash', 'trash'],
    [3, 'Faktury', null],
    [4, 'Akce', null],
    [5, 'Sent', 'sent'],
  ] as const) {
    db.run('INSERT INTO folders (id, account_id, path, name, special_use) VALUES (?, ?, ?, ?, ?)', [id, 'acc', path, path, su]);
  }
});

/** A message stored in a folder (for "kept" counts and folder contents). */
function stored(folderId: number, from: string, o: { seen?: boolean; daysOld?: number; subject?: string } = {}) {
  const id = nextMsg++;
  db.run('INSERT INTO messages (id, account_id, folder_id, uid, thread_id, subject, from_addr, date, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    id, 'acc', folderId, id, `t${id}`, o.subject ?? `Zpráva ${id}`, from, ago(o.daysOld ?? 10), o.seen ? 1 : 0,
  ]);
  return id;
}

/** n recorded actions of the user on messages from `from`. */
function acted(n: number, from: string, target: string, o: { seen?: boolean; action?: 'move' | 'flag' } = {}) {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const messageId = 1000 + nextMsg++;
    const a: RecordedAction = { accountId: 'acc', messageId, action: o.action ?? 'move', target, fromAddr: from, subject: `Akce ${i}`, wasSeen: !!o.seen, date: ago(i + 1) };
    h.record(a, ago(i));
    ids.push(messageId);
  }
  return ids;
}

const suggest = (rules: Rule[] = []) => h.suggestions({ rules, at: NOW });

test('a sender handled the same way 5+ times becomes a suggested rule', () => {
  acted(6, 'news@shop.cz', 'trash');
  const [s, ...rest] = suggest();
  assert.equal(rest.length, 0);
  assert.equal(s!.scope, 'address');
  assert.equal(s!.value, 'news@shop.cz');
  assert.equal(s!.target, 'trash');
  assert.deepEqual([s!.count, s!.total, s!.share, s!.unopened], [6, 6, 1, 6]);
  assert.deepEqual(s!.rule.conditions, [{ field: 'from', op: 'equals', value: 'news@shop.cz' }]);
  assert.deepEqual(s!.rule.actions, [{ type: 'move', folder: 'trash' }]);
  assert.equal(s!.rule.accountId, 'acc');
});

test('fewer than 5, or inconsistent behaviour, suggests nothing', () => {
  acted(4, 'a@shop.cz', 'trash');
  // 5 deleted, but 3 others read and kept in the inbox: 5/8 is not a habit.
  acted(5, 'b@other.cz', 'trash');
  for (let i = 0; i < 3; i++) stored(1, 'b@other.cz', { seen: true });
  // 5 to one folder, 2 to another: 5/7.
  acted(5, 'c@third.cz', 'Faktury');
  acted(2, 'c@third.cz', 'archive');
  assert.deepEqual(suggest(), []);
});

test('several addresses of one domain become one domain rule; free-mail domains never do', () => {
  acted(3, 'faktury@dodavatel.cz', 'Faktury');
  acted(3, 'ucetni@dodavatel.cz', 'Faktury');
  acted(3, 'pepa@gmail.com', 'trash');
  acted(3, 'jana@gmail.com', 'trash');
  const s = suggest();
  assert.equal(s.length, 1);
  assert.equal(s[0]!.value, '@dodavatel.cz');
  assert.equal(s[0]!.senders, 2);
  assert.deepEqual(s[0]!.target, { folder: 'Faktury' });
  assert.deepEqual(s[0]!.rule.conditions, [{ field: 'from', op: 'ends_with', value: '@dodavatel.cz' }]);
});

test('a domain rule replaces the same rule for one of its addresses', () => {
  acted(5, 'a@firma.cz', 'trash');
  acted(1, 'b@firma.cz', 'trash');
  const s = suggest();
  assert.deepEqual(
    s.map((x) => x.value),
    ['@firma.cz'],
  );
});

test('moved back = not meant; dismissed and already-covered patterns are hidden', () => {
  const ids = acted(5, 'news@shop.cz', 'trash');
  h.markUndone(ids[0]!, ago(0));
  assert.deepEqual(suggest(), [], 'only 4 left');

  acted(2, 'news@shop.cz', 'trash');
  const [s] = suggest();
  assert.ok(s);
  const rule = { ...s.rule, id: 1, enabled: true, hits: 0 } as unknown as Rule;
  assert.deepEqual(suggest([rule]), [], 'an enabled rule already does it');
  assert.equal(suggest([{ ...rule, enabled: false }]).length, 1, 'a disabled one does not count');

  h.dismiss(s.key);
  assert.deepEqual(suggest(), []);
  assert.equal(h.resetDismissed(), 1);
  assert.equal(suggest().length, 1);
});

test('stars: a sender whose mail is almost always starred', () => {
  for (let i = 0; i < 6; i++) stored(1, 'sef@firma.cz', { seen: true, daysOld: 1 });
  acted(6, 'sef@firma.cz', 'flag', { action: 'flag', seen: true });
  const [s] = suggest();
  assert.equal(s!.target, 'flag');
  assert.deepEqual(s!.rule.actions, [{ type: 'flag' }]);
  assert.equal(s!.rule.stop, false);
});

test('before any actions: where senders mail already sits (custom folders, trash)', () => {
  for (let i = 0; i < 6; i++) stored(4, 'promo@obchod.cz', { subject: `Sleva ${i}` });
  for (let i = 0; i < 5; i++) stored(2, 'spam@reklama.cz');
  // Mixed: half in the inbox, half in a folder.
  for (let i = 0; i < 5; i++) stored(3, 'x@mix.cz');
  for (let i = 0; i < 5; i++) stored(1, 'x@mix.cz');
  // Sent mail does not count.
  for (let i = 0; i < 9; i++) stored(5, 'me@moje.cz');
  const s = suggest();
  assert.deepEqual(
    s.map((x) => [x.value, x.target, x.source]),
    [
      ['promo@obchod.cz', { folder: 'Akce' }, 'folders'],
      ['spam@reklama.cz', 'trash', 'folders'],
    ],
  );
  assert.equal(s[0]!.samples.length, 3);

  // Recorded actions win over folder contents for the same sender.
  acted(5, 'promo@obchod.cz', 'trash');
  assert.deepEqual(
    suggest().map((x) => [x.value, x.source]),
    [
      ['promo@obchod.cz', 'actions'],
      ['spam@reklama.cz', 'folders'],
    ],
  );
});

test('switched off: nothing recorded; old actions are forgotten', () => {
  h.updateSettings({ enabled: false });
  acted(6, 'news@shop.cz', 'trash');
  assert.equal(h.stats().actions, 0);
  h.updateSettings({ enabled: true, retentionDays: 30 });
  h.record({ accountId: 'acc', messageId: 1, action: 'move', target: 'trash', fromAddr: 'a@b.cz', subject: '', wasSeen: false, date: ago(41) }, ago(40));
  h.record({ accountId: 'acc', messageId: 2, action: 'move', target: 'trash', fromAddr: 'a@b.cz', subject: '', wasSeen: false, date: ago(2) }, ago(1));
  assert.equal(h.purge(NOW), 1);
  assert.equal(h.stats().actions, 1);
});
