import { promises as dns } from 'node:dns';
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import type { ServerConfig } from './types.js';

/**
 * Find IMAP/SMTP settings from just an email address, like Thunderbird does:
 *   1. autoconfig published by the domain (autoconfig.<domain>, /.well-known/autoconfig)
 *   2. DNS SRV records (RFC 6186: _imaps._tcp, _submissions._tcp, …)
 *   3. Thunderbird ISP database, for the domain and for its MX provider
 *   4. probing common host names (imap./mail./smtp.) for open mail ports
 * The result still has to be verified by logging in (EmailCore.addAccount does that).
 */
export interface DiscoveredConfig {
  imap: ServerConfig;
  smtp: ServerConfig;
  /** Human-readable origin, e.g. "autoconfig.example.cz" or "DNS SRV". */
  source: string;
}

export interface DiscoverDeps {
  fetchText: (url: string) => Promise<string | null>;
  resolveSrv: (name: string) => Promise<{ name: string; port: number; priority: number; weight: number }[]>;
  resolveMx: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
  /** Can we open a (TLS) connection to host:port? */
  probe: (host: string, port: number, tls: boolean) => Promise<boolean>;
  /** Thunderbird ISP database base URL; set to null to never ask it. */
  ispdb: string | null;
  log?: (msg: string) => void;
}

const TIMEOUT = 6000;

async function defaultFetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), redirect: 'follow' });
    if (!r.ok) return null;
    const t = await r.text();
    return t.includes('<clientConfig') ? t : null;
  } catch {
    return null;
  }
}

function defaultProbe(host: string, port: number, tls: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    const sock = tls
      ? tlsConnect({ host, port, servername: host, timeout: TIMEOUT }, () => done(true))
      : netConnect({ host, port, timeout: TIMEOUT }, () => done(true));
    sock.on('error', () => done(false));
    sock.on('timeout', () => done(false));
  });
}

export const defaultDiscoverDeps = (): DiscoverDeps => ({
  fetchText: defaultFetchText,
  resolveSrv: (n) => dns.resolveSrv(n),
  resolveMx: (d) => dns.resolveMx(d),
  probe: defaultProbe,
  ispdb: 'https://autoconfig.thunderbird.net/v1.1/',
});

// ------------------------------------------------------------ autoconfig XML

interface XmlServer {
  type: string;
  hostname: string;
  port: number;
  socketType: string;
  username: string;
}

const tag = (block: string, name: string) => block.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i'))?.[1] ?? '';

function servers(xml: string, kind: 'incomingServer' | 'outgoingServer'): XmlServer[] {
  const re = new RegExp(`<${kind}\\s+type=["']([^"']+)["'][^>]*>([\\s\\S]*?)</${kind}>`, 'gi');
  const out: XmlServer[] = [];
  for (const m of xml.matchAll(re)) {
    const body = m[2]!;
    out.push({
      type: m[1]!.toLowerCase(),
      hostname: tag(body, 'hostname'),
      port: Number(tag(body, 'port')),
      socketType: tag(body, 'socketType').toUpperCase(),
      username: tag(body, 'username'),
    });
  }
  return out.filter((s) => s.hostname && s.port);
}

function fillPlaceholders(s: string, email: string): string {
  const [local, domain] = email.split('@');
  return s.replace(/%EMAILADDRESS%/g, email).replace(/%EMAILLOCALPART%/g, local ?? '').replace(/%EMAILDOMAIN%/g, domain ?? '');
}

/** Rank: implicit TLS first, then STARTTLS; never plain text. */
const rank = (s: XmlServer) => (s.socketType === 'SSL' ? 0 : s.socketType === 'STARTTLS' ? 1 : 9);

/** Parse a Mozilla autoconfig (clientConfig v1.1) document. */
export function parseAutoconfig(xml: string, email: string): Omit<DiscoveredConfig, 'source'> | null {
  const inc = servers(xml, 'incomingServer')
    .filter((s) => s.type === 'imap' && rank(s) < 9)
    .sort((a, b) => rank(a) - rank(b))[0];
  const out = servers(xml, 'outgoingServer')
    .filter((s) => s.type === 'smtp' && rank(s) < 9)
    .sort((a, b) => rank(a) - rank(b))[0];
  if (!inc || !out) return null;
  const conv = (s: XmlServer): ServerConfig => ({
    host: fillPlaceholders(s.hostname, email),
    port: s.port,
    secure: s.socketType === 'SSL',
    user: fillPlaceholders(s.username || '%EMAILADDRESS%', email),
  });
  return { imap: conv(inc), smtp: conv(out) };
}

// ------------------------------------------------------------------- steps

async function fromAutoconfig(email: string, domain: string, d: DiscoverDeps): Promise<DiscoveredConfig | null> {
  const q = `?emailaddress=${encodeURIComponent(email)}`;
  const urls = [
    `https://autoconfig.${domain}/mail/config-v1.1.xml${q}`,
    `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml${q}`,
    `http://autoconfig.${domain}/mail/config-v1.1.xml${q}`,
  ];
  for (const url of urls) {
    const xml = await d.fetchText(url);
    const cfg = xml && parseAutoconfig(xml, email);
    if (cfg) return { ...cfg, source: new URL(url).host };
  }
  return null;
}

async function fromSrv(email: string, domain: string, d: DiscoverDeps): Promise<DiscoveredConfig | null> {
  const first = async (name: string) => {
    try {
      const recs = (await d.resolveSrv(name)).filter((r) => r.name && r.name !== '.' && r.port);
      return recs.sort((a, b) => a.priority - b.priority || b.weight - a.weight)[0] ?? null;
    } catch {
      return null;
    }
  };
  const [imaps, imap, subs, sub] = await Promise.all([
    first(`_imaps._tcp.${domain}`),
    first(`_imap._tcp.${domain}`),
    first(`_submissions._tcp.${domain}`),
    first(`_submission._tcp.${domain}`),
  ]);
  const i = imaps ? { host: imaps.name, port: imaps.port, secure: true } : imap ? { host: imap.name, port: imap.port, secure: false } : null;
  const s = subs ? { host: subs.name, port: subs.port, secure: true } : sub ? { host: sub.name, port: sub.port, secure: false } : null;
  if (!i || !s) return null;
  const strip = (h: string) => h.replace(/\.$/, '');
  return { imap: { ...i, host: strip(i.host), user: email }, smtp: { ...s, host: strip(s.host), user: email }, source: 'DNS SRV' };
}

async function fromIspdb(email: string, domain: string, d: DiscoverDeps, label = 'Thunderbird ISPDB'): Promise<DiscoveredConfig | null> {
  if (!d.ispdb) return null;
  const xml = await d.fetchText(`${d.ispdb}${encodeURIComponent(domain)}`);
  const cfg = xml && parseAutoconfig(xml, email);
  return cfg ? { ...cfg, source: label } : null;
}

/** Registrable domain of an MX host: "mx1.mail.seznam.cz" → "seznam.cz" (good enough for ISPDB lookups). */
function baseDomain(host: string): string {
  const parts = host.replace(/\.$/, '').toLowerCase().split('.');
  const twoLevelTld = /^(co|com|net|org|gov|ac)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  return parts.slice(twoLevelTld ? -3 : -2).join('.');
}

async function fromMx(email: string, domain: string, d: DiscoverDeps): Promise<DiscoveredConfig | null> {
  let mx: { exchange: string; priority: number }[];
  try {
    mx = await d.resolveMx(domain);
  } catch {
    return null;
  }
  const best = mx.sort((a, b) => a.priority - b.priority)[0];
  if (!best) return null;
  const provider = baseDomain(best.exchange);
  if (provider === domain) return null;
  return fromAutoconfig(email, provider, d).then((r) => r ?? fromIspdb(email, provider, d, `ISPDB (MX → ${provider})`));
}

async function fromProbe(email: string, domain: string, d: DiscoverDeps): Promise<DiscoveredConfig | null> {
  const pick = async (cands: [string, number, boolean][]) => {
    for (const [host, port, tls] of cands) if (await d.probe(host, port, tls)) return { host, port, secure: tls };
    return null;
  };
  const [imap, smtp] = await Promise.all([
    pick([
      [`imap.${domain}`, 993, true],
      [`mail.${domain}`, 993, true],
      [domain, 993, true],
      [`imap.${domain}`, 143, false],
      [`mail.${domain}`, 143, false],
    ]),
    pick([
      [`smtp.${domain}`, 465, true],
      [`mail.${domain}`, 465, true],
      [`smtp.${domain}`, 587, false],
      [`mail.${domain}`, 587, false],
      [domain, 465, true],
      [domain, 587, false],
    ]),
  ]);
  if (!imap || !smtp) return null;
  return { imap: { ...imap, user: email }, smtp: { ...smtp, user: email }, source: 'zkouška běžných adres' };
}

export async function discoverAccount(email: string, deps: Partial<DiscoverDeps> = {}): Promise<DiscoveredConfig | null> {
  const d = { ...defaultDiscoverDeps(), ...deps };
  const domain = email.split('@')[1]?.trim().toLowerCase();
  if (!domain) throw new Error('Neplatná e-mailová adresa');
  for (const step of [fromAutoconfig, fromSrv, fromIspdb, fromMx, fromProbe]) {
    const r = await step(email.trim(), domain, d).catch(() => null);
    if (r) {
      d.log?.(`discovered ${email} via ${r.source}`);
      return r;
    }
  }
  return null;
}
