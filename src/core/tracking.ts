/**
 * Parcel tracking: a shipping e-mail (DPD, PPL, Zásilkovna, Česká pošta, …) → the link where the
 * parcel can be followed. The tracking link in the message wins; without one, the link is built from
 * the carrier and the parcel number found in the text.
 */
import type { Tracking } from './types.js';

interface Carrier {
  name: string;
  /** Host of its tracking pages (a link to it in the message is the tracking link). */
  host: RegExp;
  /** Sender domain or a mention in the text that says the message is about this carrier. */
  mention: RegExp;
  /** Its parcel number. */
  number: RegExp;
  url: (n: string) => string;
  /** The number is distinctive enough to be taken without a "číslo zásilky"-like word next to it. */
  distinctive?: boolean;
}

const CARRIERS: Carrier[] = [
  {
    name: 'Zásilkovna',
    host: /(^|\.)(packeta\.com|zasilkovna\.cz|packeta\.cz)$/i,
    mention: /zásilkovn|zasilkovn|packeta/i,
    number: /\bZ\s?\d{3}\s?\d{3}\s?\d{4}\b/,
    url: (n) => `https://tracking.packeta.com/cs/?id=${n}`,
    distinctive: true,
  },
  {
    name: 'UPS',
    host: /(^|\.)ups\.com$/i,
    mention: /\bUPS\b/,
    number: /\b1Z[0-9A-Z]{16}\b/,
    url: (n) => `https://www.ups.com/track?tracknum=${n}`,
    distinctive: true,
  },
  {
    name: 'DPD',
    host: /(^|\.)(dpd\.(cz|de|com|sk)|dpdgroup\.com|dpd\.co\.uk)$/i,
    mention: /\bDPD\b|@dpd\./i,
    number: /\b\d{14}\b/,
    url: (n) => `https://tracking.dpd.de/status/cs_CZ/parcel/${n}`,
  },
  {
    name: 'PPL',
    host: /(^|\.)ppl\.cz$/i,
    mention: /\bPPL\b|@ppl\.cz/i,
    number: /\b\d{11}\b/,
    url: (n) => `https://www.ppl.cz/vyhledat-zasilku?shipmentId=${n}`,
  },
  {
    name: 'GLS',
    host: /(^|\.)(gls-group\.(eu|com)|gls-czech\.com)$/i,
    mention: /\bGLS\b|@gls/i,
    number: /\b\d{11,12}\b/,
    url: (n) => `https://gls-group.com/CZ/cs/sledovani-zasilek?match=${n}`,
  },
  {
    name: 'Česká pošta',
    host: /(^|\.)(postaonline\.cz|cpost\.cz|balikovna\.cz)$/i,
    mention: /česká pošta|ceska posta|balíkovn|balikovn|@cpost\.cz|postaonline/i,
    // UPU S10: two letters, nine digits, two letters (DR123456789CZ).
    number: /\b[A-Z]{2}\d{9}[A-Z]{2}\b/,
    url: (n) => `https://www.postaonline.cz/trackandtrace/-/zasilka/cislo?parcelNumbers=${n}`,
  },
  {
    name: 'DHL',
    host: /(^|\.)dhl\.(com|de|cz)$/i,
    mention: /\bDHL\b|@dhl\./i,
    number: /\b\d{10}\b|\bJJD\d{10,20}\b/,
    url: (n) => `https://www.dhl.com/cz-cs/home/tracking.html?tracking-id=${n}`,
  },
  {
    name: 'FedEx',
    host: /(^|\.)fedex\.com$/i,
    mention: /fedex/i,
    number: /\b\d{12}\b/,
    url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  },
  {
    name: 'WE|DO',
    host: /(^|\.)wedo\.cz$/i,
    mention: /we\|do|wedo\.cz/i,
    number: /\b\d{10,14}\b/,
    url: (n) => `https://www.wedo.cz/sledovani-zasilky/?code=${n}`,
  },
];

/** Words of a tracking link ("Sledovat zásilku", "Track your parcel", …). */
const TRACK_TEXT = /sledov|sledování|track|trace|kde je (moje |vaše )?(zásilka|balík)|stav (zásilky|balíku|objednávky)|sendungsverfolgung/i;
/** Path of a tracking page. */
const TRACK_PATH = /track|trace|sledov|zasilk|parcel|shipment|sendung/i;
/** Words that say a number next to them is a parcel number. */
const NUMBER_WORD =
  /(číslo|čísla|cislo) (zásilky|zasilky|balíku|baliku|balíčku|pro sledování|zásilek)|sledovací číslo|tracking (number|no\.?|id|code)|parcel (number|no\.?)|shipment (number|id)|podací číslo|sendungsnummer/i;
/** Words that say the message is about a parcel on its way. */
const SHIPPING_WORD = /zásilk|zasilk|balík|balik|balíč|doruč|doruc|parcel|shipment|shipped|package|delivery|sendung|odeslán|expedov/i;

const decode = (s: string) =>
  s
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, ' ');

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** The tracking link in the HTML: a link to a carrier's tracking page, else a link with tracking words. */
function fromLinks(html: string): Tracking | null {
  let worded: Tracking | null = null;
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode(m[2]!.trim());
    if (!/^https?:\/\//i.test(href)) continue;
    const text = decode(m[3]!.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    const host = hostOf(href);
    const carrier = CARRIERS.find((c) => c.host.test(host));
    let path = '';
    try {
      const u = new URL(href);
      path = u.pathname + u.search;
    } catch {
      /* not a URL */
    }
    if (carrier && (TRACK_PATH.test(path) || TRACK_TEXT.test(text))) return { carrier: carrier.name, url: href };
    // A shop's own "Sledovat zásilku" page (or a redirect to the carrier): the first one, unless a carrier link follows.
    if (!worded && text.length <= 60 && /sledovat|sledování|track (your|my|the)? ?(order|parcel|package|shipment)|sledovat (zásilku|balík|objednávku)/i.test(text) && !/unsubscri|odhlás/i.test(text + href)) {
      worded = { carrier: CARRIERS.find((c) => c.mention.test(text))?.name ?? '', url: href };
    }
  }
  return worded;
}

/** The parcel number: right after a "číslo zásilky"-like word, or anywhere when it is distinctive. */
function numberIn(text: string, c: Carrier): string | null {
  const re = new RegExp(NUMBER_WORD.source, 'gi');
  for (const w of text.matchAll(re)) {
    const after = text.slice(w.index! + w[0].length, w.index! + w[0].length + 60);
    const n = after.match(c.number);
    if (n) return n[0].replace(/\s/g, '');
  }
  if (c.distinctive) {
    const n = text.match(c.number);
    if (n) return n[0].replace(/\s/g, '');
  }
  return null;
}

export interface TrackingInput {
  fromAddress?: string | null;
  fromName?: string | null;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
}

/** Where to follow the parcel this message is about; null when it is not a shipping message. */
export function findTracking(m: TrackingInput): Tracking | null {
  const text = `${m.subject ?? ''}\n${m.text ?? ''}`;
  const html = m.html ?? '';
  const plain = html ? decode(html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ')) : '';
  const all = `${text}\n${plain}`;
  // Not about a parcel at all: nothing to look for (keeps "Sledovat nás na Facebooku" out).
  if (!SHIPPING_WORD.test(all)) return null;

  if (html) {
    const link = fromLinks(html);
    if (link) return link;
  }
  const sender = `${m.fromAddress ?? ''} ${m.fromName ?? ''}`;
  // The sender's carrier first (an e-mail from DPD), then the carriers the text mentions.
  const ordered = [
    ...CARRIERS.filter((c) => c.mention.test(sender) || c.host.test((m.fromAddress ?? '').split('@')[1] ?? '')),
    ...CARRIERS.filter((c) => c.mention.test(all)),
    ...CARRIERS.filter((c) => c.distinctive),
  ];
  for (const c of new Set(ordered)) {
    const n = numberIn(all, c);
    if (n) return { carrier: c.name, url: c.url(n), number: n };
  }
  return null;
}
