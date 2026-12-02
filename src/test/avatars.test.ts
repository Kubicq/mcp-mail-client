/** Sender pictures: own pictures per address/domain, automatic company logos, sharing between computers. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmailCore } from '../core/core.js';
import { MemorySecretStore } from '../core/secrets.js';
import { iconLinks, orgDomain } from '../core/logo-finder.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const LOGO = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('own pictures win over the company logo; logos are looked up once per domain, never for free mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'emailapp-av-'));
  const asked: string[] = [];
  const core = new EmailCore({
    dataDir: dir,
    secrets: new MemorySecretStore(),
    logoFinder: async (d) => {
      asked.push(d);
      return d === 'alza.cz' ? { image: LOGO, source: 'bimi' } : null;
    },
  });
  let announced = 0;
  core.on('change', (c) => c.kind === 'settings.updated' && c.data['auto'] && announced++);
  try {
    const first = core.avatars.forAddresses(['News@Alza.cz', 'eva@alza.cz', 'petr@gmail.com', 'x@nologo.cz']);
    assert.deepEqual(first, { 'news@alza.cz': null, 'eva@alza.cz': null, 'petr@gmail.com': null, 'x@nologo.cz': null }, 'initials until found');
    await wait(600);
    assert.deepEqual(asked.sort(), ['alza.cz', 'nologo.cz'], 'one lookup per domain, none for gmail.com');
    assert.equal(announced, 1, 'found logos announced once');
    assert.deepEqual(core.avatars.forAddresses(['news@alza.cz', 'x@nologo.cz']), { 'news@alza.cz': LOGO, 'x@nologo.cz': null });
    core.avatars.forAddresses(['x@nologo.cz']);
    await wait(50);
    assert.equal(asked.length, 2, '"not found" is remembered too');
    assert.equal(core.avatars.info('eva@alza.cz').auto, 'found');
    assert.equal(core.avatars.info('petr@gmail.com').auto, 'public');

    core.setAvatar('domain', 'eva@alza.cz', PNG);
    assert.equal(core.avatars.forAddresses(['news@alza.cz'])['news@alza.cz'], PNG, 'own domain picture beats the logo');
    const PNG2 = 'data:image/png;base64,AAAA';
    core.setAvatar('address', 'petr@gmail.com', PNG2);
    assert.equal(core.avatars.forAddresses(['petr@gmail.com'])['petr@gmail.com'], PNG2);
    core.setAvatar('domain', 'eva@alza.cz', null);
    assert.equal(core.avatars.forAddresses(['news@alza.cz'])['news@alza.cz'], LOGO, 'removed: back to the logo');
    assert.throws(() => core.setAvatar('address', 'a@b.cz', 'https://evil/x.png'));

    core.avatars.updateSettings({ autoLogos: false });
    assert.equal(core.avatars.forAddresses(['news@alza.cz'])['news@alza.cz'], null, 'off: no logos');
    assert.deepEqual(
      core.avatars.listManual().map((x) => [x.key, !!x.image]).sort(),
      [['addr:petr@gmail.com', true], ['domain:alza.cz', false]],
      'own pictures and removals are shared, logos are not',
    );
  } finally {
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('company domain and website icon links', () => {
  assert.equal(orgDomain('news.alza.cz'), 'alza.cz');
  assert.equal(orgDomain('mail.shop.example.co.uk'), 'example.co.uk');
  assert.equal(orgDomain('firma.cz'), 'firma.cz');
  const html = `<head><link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel='apple-touch-icon' href='/apple.png'>
    <link rel="mask-icon" href="/mask.svg"><link rel="icon" type="image/png" sizes="192x192" href="https://cdn.x.cz/i192.png?a=1&amp;b=2"></head>`;
  assert.deepEqual(iconLinks(html, 'https://www.x.cz/'), ['https://cdn.x.cz/i192.png?a=1&b=2', 'https://www.x.cz/apple.png', 'https://www.x.cz/favicon-16.png']);
});
