/** Server autodiscovery: autoconfig XML, DNS SRV, ISPDB/MX, probing, and addAccount with only email + password. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoverAccount, parseAutoconfig, type DiscoverDeps } from '../core/discover.js';
import { mailFixture } from './fixtures.js';
import { EmailCore, MemorySecretStore } from '../core/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const XML = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="firma.cz">
    <incomingServer type="pop3"><hostname>pop.firma.cz</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
    <incomingServer type="imap"><hostname>imap.firma.cz</hostname><port>143</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></incomingServer>
    <incomingServer type="imap"><hostname>mail.firma.cz</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
    <outgoingServer type="smtp"><hostname>smtp.firma.cz</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILLOCALPART%</username></outgoingServer>
  </emailProvider>
</clientConfig>`;

/** Deps where nothing exists, so each test switches on exactly one source. */
const none = (over: Partial<DiscoverDeps> = {}): Partial<DiscoverDeps> => ({
  fetchText: async () => null,
  resolveSrv: async () => {
    throw new Error('ENOTFOUND');
  },
  resolveMx: async () => [],
  probe: async () => false,
  ispdb: 'https://ispdb.test/',
  ...over,
});

test('parseAutoconfig prefers SSL IMAP, fills placeholders, ignores POP3', () => {
  const c = parseAutoconfig(XML, 'jan.novak@firma.cz')!;
  assert.deepEqual(c.imap, { host: 'mail.firma.cz', port: 993, secure: true, user: 'jan.novak' });
  assert.deepEqual(c.smtp, { host: 'smtp.firma.cz', port: 587, secure: false, user: 'jan.novak' });
  assert.equal(parseAutoconfig('<clientConfig></clientConfig>', 'a@b.cz'), null);
});

test('domain autoconfig is tried first (autoconfig.<domain>, then .well-known)', async () => {
  const asked: string[] = [];
  const r = await discoverAccount(
    'jan@firma.cz',
    none({
      fetchText: async (url) => {
        asked.push(url);
        return url.includes('/.well-known/') ? XML : null;
      },
    }),
  );
  assert.equal(r?.source, 'firma.cz');
  assert.equal(r?.imap.host, 'mail.firma.cz');
  assert.match(asked[0]!, /^https:\/\/autoconfig\.firma\.cz\/mail\/config-v1\.1\.xml\?emailaddress=jan%40firma\.cz$/);
});

test('DNS SRV records (RFC 6186)', async () => {
  const srv: Record<string, { name: string; port: number; priority: number; weight: number }[]> = {
    '_imaps._tcp.firma.cz': [
      { name: 'imap2.firma.cz.', port: 993, priority: 20, weight: 0 },
      { name: 'imap1.firma.cz.', port: 993, priority: 10, weight: 0 },
    ],
    '_submission._tcp.firma.cz': [{ name: 'smtp.firma.cz.', port: 587, priority: 0, weight: 0 }],
    '_submissions._tcp.firma.cz': [{ name: '.', port: 0, priority: 0, weight: 0 }],
  };
  const r = await discoverAccount(
    'jan@firma.cz',
    none({
      resolveSrv: async (n) => {
        if (!srv[n]) throw new Error('ENOTFOUND');
        return srv[n]!;
      },
    }),
  );
  assert.equal(r?.source, 'DNS SRV');
  assert.deepEqual(r?.imap, { host: 'imap1.firma.cz', port: 993, secure: true, user: 'jan@firma.cz' });
  assert.deepEqual(r?.smtp, { host: 'smtp.firma.cz', port: 587, secure: false, user: 'jan@firma.cz' });
});

test('ISPDB via the MX provider (custom domain hosted at a big provider)', async () => {
  const r = await discoverAccount(
    'jan@mojefirma.cz',
    none({
      resolveMx: async () => [{ exchange: 'mx1.mail.seznam.cz', priority: 10 }],
      fetchText: async (url) => (url === 'https://ispdb.test/seznam.cz' ? XML : null),
    }),
  );
  assert.match(r!.source, /MX → seznam\.cz/);
});

test('probing common host names is the last resort; nothing found → null', async () => {
  const open = new Set(['mail.firma.cz:993', 'mail.firma.cz:465']);
  const r = await discoverAccount('jan@firma.cz', none({ probe: async (h, p) => open.has(`${h}:${p}`) }));
  assert.deepEqual([r?.imap.host, r?.imap.port, r?.smtp.port], ['mail.firma.cz', 993, 465]);
  assert.equal(await discoverAccount('jan@firma.cz', none()), null);
});

test('addAccount with only email + password: discovery + local-part login fallback', async () => {
  const fx = await mailFixture(11543, 11525);
  const dataDir = mkdtempSync(join(tmpdir(), 'emailapp-disc-'));
  const core = new EmailCore({
    dataDir,
    secrets: new MemorySecretStore(),
    discover: none({
      resolveSrv: async (n) => {
        if (n === '_imap._tcp.example.com') return [{ name: '127.0.0.1', port: 11543, priority: 0, weight: 0 }];
        if (n === '_submission._tcp.example.com') return [{ name: '127.0.0.1', port: 11525, priority: 0, weight: 0 }];
        throw new Error('ENOTFOUND');
      },
    }),
  });
  try {
    // The test server knows the user as "testuser", not "testuser@example.com": the local part is tried next.
    const a = await core.addAccount({ email: 'testuser@example.com', imapPassword: 'testpass' });
    assert.equal(a.discoveredVia, 'DNS SRV');
    assert.equal(a.imap.host, '127.0.0.1');
    assert.equal(a.imap.user, 'testuser');
    assert.equal(a.smtp.user, 'testuser');

    const nothing = new EmailCore({ dataDir: join(dataDir, 'b'), secrets: new MemorySecretStore(), discover: none() });
    await assert.rejects(nothing.addAccount({ email: 'x@nikde.cz', imapPassword: 'p' }), /nepodařilo zjistit automaticky/);
    await nothing.close();
  } finally {
    await core.close();
    await fx.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
