import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';

/**
 * Looking up a company's logo by its domain, without any third-party service:
 *  1. BIMI: the logo a company publishes in DNS for e-mail (`default._bimi.<domain>`, an SVG);
 *  2. the icon of the company's website (apple-touch-icon / icon links, then /favicon.ico).
 * Only the sender's own domain is contacted. Requests go to public addresses over HTTPS only, with
 * size and time limits.
 */

export interface FoundLogo {
  /** data: URL */
  image: string;
  source: 'bimi' | 'site';
}

export type LogoFinder = (domain: string) => Promise<FoundLogo | null>;

const TIMEOUT = 6000;
const MAX_PAGE = 400_000;
const MAX_IMAGE = 200_000;
/** Some sites refuse requests that do not look like a browser. */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);

/** news.alza.cz → alza.cz; shop.example.co.uk → example.co.uk */
export function orgDomain(domain: string): string {
  const p = domain.toLowerCase().split('.').filter(Boolean);
  if (p.length <= 2) return p.join('.');
  const n = p.at(-1)!.length === 2 && SLD.has(p.at(-2)!) ? 3 : 2;
  return p.slice(-n).join('.');
}

function privateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
  }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** GET over HTTPS to public addresses only; follows up to 4 redirects; stops at `max` bytes. */
async function get(url: string, max: number, stopAt?: RegExp): Promise<{ url: string; type: string; body: Buffer } | null> {
  let u = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (u.protocol !== 'https:') return null;
    const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT), headers: { 'user-agent': UA, accept: '*/*', 'accept-language': 'cs,en;q=0.8' } }).catch(() => null);
    if (!r) return null;
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) return null;
      u = new URL(loc, u);
      continue;
    }
    if (!r.ok || !r.body) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(Buffer.from(value));
      // A web page: only its <head> is needed.
      if (stopAt && stopAt.test(Buffer.concat(chunks).toString('latin1'))) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        if (stopAt) break;
        return null;
      }
    }
    return { url: u.toString(), type: (r.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(), body: Buffer.concat(chunks) };
  }
  return null;
}

function imageType(type: string, body: Buffer, url: string): string | null {
  if (body.length < 70) return null;
  const head = body.subarray(0, 512).toString('latin1');
  if (body[0] === 0x89 && head.startsWith('\x89PNG')) return 'image/png';
  if (body[0] === 0xff && body[1] === 0xd8) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (body[0] === 0 && body[1] === 0 && body[2] === 1 && body[3] === 0) return 'image/x-icon';
  if (/<svg[\s>]/i.test(body.subarray(0, 4000).toString('utf8'))) return 'image/svg+xml';
  if (type.startsWith('image/') && !/\.(html?)$/i.test(url)) return type;
  return null;
}

async function image(url: string): Promise<string | null> {
  const r = await get(url, MAX_IMAGE).catch(() => null);
  if (!r) return null;
  const t = imageType(r.type, r.body, r.url);
  return t ? `data:${t};base64,${r.body.toString('base64')}` : null;
}

async function bimi(domain: string): Promise<string | null> {
  const txt = await dns.resolveTxt(`default._bimi.${domain}`).catch(() => [] as string[][]);
  for (const rec of txt) {
    const s = rec.join('');
    if (!/^v=BIMI1/i.test(s)) continue;
    const l = /(?:^|;)\s*l=([^;\s]+)/i.exec(s)?.[1];
    if (!l) continue;
    const img = await image(l);
    if (img?.startsWith('data:image/svg+xml')) return img;
  }
  return null;
}

/** Icon links of a web page, best first (bigger, apple-touch-icon, svg). */
export function iconLinks(html: string, base: string): string[] {
  const out: { href: string; score: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (n: string) => new RegExp(`\\b${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(2).find((x) => x !== undefined);
    const rel = (attr('rel') ?? '').toLowerCase();
    const href = attr('href');
    if (!href || !/\bicon\b|apple-touch-icon/.test(rel) || rel.includes('mask-icon')) continue;
    const size = Math.max(0, ...(attr('sizes') ?? '').split(/\s+/).map((s) => Number(s.split('x')[0]) || 0));
    const svg = /\.svg(\?|$)/i.test(href) || (attr('type') ?? '').includes('svg');
    const score = (rel.includes('apple-touch-icon') ? 180 : 0) + (svg ? 150 : 0) + Math.min(size, 256);
    try {
      out.push({ href: new URL(href.replace(/&amp;/g, '&'), base).toString(), score });
    } catch {
      /* bad url */
    }
  }
  return out.sort((a, b) => b.score - a.score).map((x) => x.href);
}

async function siteIcon(domain: string): Promise<string | null> {
  for (const host of [domain, `www.${domain}`]) {
    const page = await get(`https://${host}/`, MAX_PAGE, /<\/head>|<body/i).catch(() => null);
    if (!page) {
      const ico = await image(`https://${host}/favicon.ico`);
      if (ico) return ico;
      continue;
    }
    const links = iconLinks(page.body.toString('utf8'), page.url);
    for (const href of [...links.slice(0, 3), new URL('/favicon.ico', page.url).toString()]) {
      const img = await image(href);
      if (img) return img;
    }
  }
  return null;
}

/** The default finder: BIMI of the domain (or its organization), then the website icon. */
export const findLogo: LogoFinder = async (domain) => {
  const org = orgDomain(domain);
  for (const d of new Set([domain, org])) {
    const img = await bimi(d);
    if (img) return { image: img, source: 'bimi' };
  }
  for (const d of new Set([org, domain])) {
    const img = await siteIcon(d);
    if (img) return { image: img, source: 'site' };
  }
  return null;
};
