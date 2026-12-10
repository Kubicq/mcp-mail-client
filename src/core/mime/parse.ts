import { simpleParser, type AddressObject, type EmailAddress } from 'mailparser';
import type { Address, AttachmentInfo, MessageFlags, ReceiptKind, SpecialUse, Unsubscribe } from '../types.js';

/** Minimal view of imapflow's MessageAddressObject. */
interface ImapAddress {
  name?: string;
  address?: string;
}

export function normAddresses(list: ImapAddress[] | undefined | null): Address[] {
  return (list ?? [])
    .filter((a) => a.address)
    .map((a) => ({ name: (a.name ?? '').trim(), address: a.address!.trim().toLowerCase() }));
}

/** Message-IDs as stored: always without angle brackets. */
export function normMsgId(id: string | undefined | null): string | null {
  if (!id) return null;
  const m = id.trim().match(/<([^>]+)>/);
  return (m ? m[1]! : id.trim()) || null;
}

export function parseMsgIdList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const ids = raw.match(/<[^>]+>/g);
  return ids ? ids.map((x) => x.slice(1, -1)) : raw.split(/\s+/).filter(Boolean);
}

/** Parse the raw header block requested via fetch({ headers: [...] }). */
export function parseHeaderBlock(buf: Buffer | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!buf) return out;
  const text = buf.toString('utf8').replace(/\r?\n[ \t]+/g, ' ');
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

const SYSTEM_FLAGS = new Set(['\\seen', '\\flagged', '\\answered', '\\draft', '\\deleted', '\\recent']);

/** ASCII characters an IMAP keyword (an atom) may contain as is. `=` is left out: it is the escape. */
const KEYWORD_SAFE = /^[A-Za-z0-9!#$&'+,\-./:;<>?@^_`|~[]$/;

/**
 * Tag name → IMAP keyword. A keyword is an atom: no spaces, no non-ASCII, none of ( ) { % * " \ ].
 * Every other character is written as its UTF-8 bytes in `=xx` form, the convention other clients
 * already use on this server (e.g. "odpov=c4=9bd=c4=9bt!" for "odpovědět!").
 */
export function encodeKeyword(name: string): string {
  let out = '';
  for (const ch of name) {
    if (KEYWORD_SAFE.test(ch)) out += ch;
    else for (const b of Buffer.from(ch, 'utf8')) out += '=' + b.toString(16).padStart(2, '0');
  }
  return out;
}

/** IMAP keyword → tag name; anything that is not valid `=xx` UTF-8 is returned unchanged. */
export function decodeKeyword(raw: string): string {
  if (!/=[0-9a-f]{2}/i.test(raw)) return raw;
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; ) {
    const m = /^=([0-9a-f]{2})/i.exec(raw.slice(i));
    if (m) {
      bytes.push(parseInt(m[1]!, 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(raw.codePointAt(i)!);
      bytes.push(...Buffer.from(ch, 'utf8'));
      i += ch.length;
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return raw;
  }
}

export function flagsFromSet(flags: Set<string> | undefined): MessageFlags {
  const f = new Set([...(flags ?? [])].map((x) => x.toLowerCase()));
  return {
    seen: f.has('\\seen'),
    flagged: f.has('\\flagged'),
    answered: f.has('\\answered'),
    draft: f.has('\\draft'),
    keywords: [...(flags ?? [])]
      .filter((x) => !SYSTEM_FLAGS.has(x.toLowerCase()))
      .map(decodeKeyword)
      .sort(),
  };
}

/** imapflow bodyStructure node (only the fields we read). */
export interface BodyNode {
  part?: string;
  type?: string;
  parameters?: Record<string, string>;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
  size?: number;
  id?: string;
  childNodes?: BodyNode[];
}

/** Attachment list from BODYSTRUCTURE, so we know about attachments before downloading the body. */
export function attachmentsFromStructure(root: BodyNode | undefined): Omit<AttachmentInfo, 'id'>[] {
  const out: Omit<AttachmentInfo, 'id'>[] = [];
  const walk = (n: BodyNode) => {
    if (n.childNodes?.length) {
      n.childNodes.forEach(walk);
      return;
    }
    const type = (n.type ?? 'application/octet-stream').toLowerCase();
    const filename = n.dispositionParameters?.['filename'] ?? n.parameters?.['name'];
    const disp = (n.disposition ?? '').toLowerCase();
    const isBodyText = (type === 'text/plain' || type === 'text/html') && disp !== 'attachment' && !filename;
    if (isBodyText || type.startsWith('multipart/')) return;
    if (disp === 'attachment' || filename || (disp === 'inline' && !type.startsWith('text/'))) {
      out.push({
        filename: filename ?? `part-${n.part ?? out.length + 1}`,
        contentType: type,
        size: n.size ?? 0,
        partId: n.part ?? '1',
        inline: disp === 'inline' && !!n.id,
        contentId: n.id ? normMsgId(n.id) : null,
      });
    }
  };
  if (root) walk(root);
  return out;
}

/** Is this BODYSTRUCTURE a read receipt or delivery report (multipart/report)? */
export function isReportStructure(root: BodyNode | undefined): boolean {
  if (!root || (root.type ?? '').toLowerCase() !== 'multipart/report') return false;
  const rt = (root.parameters?.['report-type'] ?? '').toLowerCase();
  return rt === 'disposition-notification' || rt === 'delivery-status';
}

/**
 * What a receipt says, read from its raw source: an MDN (read receipt, RFC 8098) or a DSN (delivery
 * report, RFC 3464). `for` is the Message-ID of the confirmed message (without angle brackets).
 * Null when the source is not a receipt or names no message.
 */
export function parseReceipt(source: Buffer | string): { for: string; kind: ReceiptKind; by: string } | null {
  const raw = (typeof source === 'string' ? source : source.toString('utf8')).replace(/\r?\n[ \t]+/g, ' ');
  const top = raw.split(/\r?\n\r?\n/, 1)[0] ?? '';
  const ct = /^content-type:\s*multipart\/report\b[^\n]*report-type\s*=\s*"?([\w-]+)/im.exec(top);
  if (!ct) return null;
  const type = ct[1]!.toLowerCase();
  const field = (name: string, text = raw) => new RegExp(`^${name}:[ \\t]*(.+?)\\s*$`, 'im').exec(text)?.[1] ?? null;
  const addr = (v: string | null) => (v ? v.replace(/^[^;]*;\s*/, '').replace(/^<|>$/g, '').trim().toLowerCase() : '');
  const recipients = [...raw.matchAll(/^final-recipient:[ \t]*(.+?)\s*$/gim)].map((m) => addr(m[1]!));
  const by = [...new Set(recipients.filter(Boolean))].join(', ');
  // The confirmed message's Message-ID inside the returned headers (after the report part), not the receipt's own.
  const returned = () => {
    const at = raw.search(/^content-type:\s*(message\/rfc822|text\/rfc822-headers|message\/rfc822-headers)\b/im);
    return at >= 0 ? field('message-id', raw.slice(at)) : null;
  };
  const refs = () => normMsgId(field('in-reply-to', top)) ?? parseMsgIdList(field('references', top)).pop() ?? null;

  if (type === 'disposition-notification') {
    const orig = normMsgId(field('original-message-id')) ?? normMsgId(returned()) ?? refs();
    if (!orig) return null;
    const disp = (field('disposition') ?? '').toLowerCase();
    return { for: orig, kind: /\bdeleted\b/.test(disp) ? 'deleted' : 'read', by };
  }
  if (type === 'delivery-status') {
    const envid = field('original-envelope-id');
    const orig = (envid ? normMsgId(envid.replace(/\+([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))) : null) ?? normMsgId(returned()) ?? refs();
    if (!orig) return null;
    const actions = [...raw.matchAll(/^action:[ \t]*(\w+)/gim)].map((m) => m[1]!.toLowerCase());
    const kind: ReceiptKind = actions.includes('failed') ? 'failed' : actions.includes('delayed') ? 'delayed' : 'delivered';
    return { for: orig, kind, by };
  }
  return null;
}

/**
 * The List-Unsubscribe header (and List-Unsubscribe-Post): a web address, preferring https, and/or a
 * mailto address. Null when it names neither.
 */
export function parseListUnsubscribe(header: string | undefined | null, post?: string | null): Unsubscribe | null {
  if (!header) return null;
  const items = [...header.matchAll(/<([^>]+)>/g)].map((m) => m[1]!.replace(/\s+/g, ''));
  const url = items.find((u) => /^https:\/\//i.test(u)) ?? items.find((u) => /^http:\/\//i.test(u));
  const mailto = items.find((u) => /^mailto:[^@\s]+@/i.test(u));
  if (!url && !mailto) return null;
  const out: Unsubscribe = {};
  if (url) out.url = url;
  if (mailto) out.mailto = mailto;
  if (url && /^https:/i.test(url) && /List-Unsubscribe\s*=\s*One-Click/i.test(post ?? '')) out.oneClick = true;
  return out;
}

const UNSUB_TEXT = /unsubscri|odhl[aá][sš]|zru[sš]it\s+odb[eě]r|odb[eě]r\s+zru|abmelden|d[ée]sinscri|d[ée]sabonn|opt[\s-]?out|odjava|wypisz|leiratkoz/i;
const UNSUB_HREF = /unsubscri|optout|opt-out|odhlas|abmeld|desinscri|leave|remove/i;
const decodeEntities = (s: string) =>
  s
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, ' ');

/**
 * A newsletter without the header: the unsubscribe link in its HTML, found by the link's words
 * ("Unsubscribe", "Odhlásit z odběru", …) or its address (…/unsubscribe…). The last such link wins:
 * it is the one in the footer.
 */
export function unsubscribeFromHtml(html: string | null | undefined): Unsubscribe | null {
  if (!html) return null;
  let found: string | null = null;
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeEntities(m[2]!.trim());
    if (!/^https?:\/\//i.test(href)) continue;
    const text = decodeEntities(m[3]!.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (text.length > 120) continue;
    if (UNSUB_TEXT.test(text) || (UNSUB_HREF.test(href) && /unsubscri|optout|opt-out|odhlas|abmeld|desinscri/i.test(href))) found = href;
  }
  return found ? { url: found, fromBody: true } : null;
}

export interface ParsedBody {
  text: string;
  html: string | null;
  /** From the List-Unsubscribe header of the full source; null when there is none. */
  unsubscribe?: Unsubscribe | null;
}

export async function parseSource(source: Buffer): Promise<ParsedBody> {
  const p = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  const html = typeof p.html === 'string' ? p.html : null;
  const line = (name: string) => {
    const h = p.headerLines.find((l) => l.key === name);
    return h ? h.line.slice(h.line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim() : null;
  };
  return { text: (p.text ?? '').trim(), html, unsubscribe: parseListUnsubscribe(line('list-unsubscribe'), line('list-unsubscribe-post')) };
}

export function addressesFromParsed(a: AddressObject | AddressObject[] | undefined): Address[] {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  const flat: EmailAddress[] = list.flatMap((x) => x.value);
  return normAddresses(flat.map((x) => ({ name: x.name, address: x.address })));
}

const NAME_HINTS: [SpecialUse, RegExp][] = [
  ['inbox', /^inbox$/i],
  ['sent', /^(sent|sent items|sent mail|sent messages|odeslan[aá]( po[sš]ta)?|odeslan[eé])$/i],
  ['drafts', /^(drafts?|koncepty|rozepsan[eé])$/i],
  ['trash', /^(trash|deleted|deleted items|deleted messages|ko[sš]|odstran[eě]n[aá]( po[sš]ta)?)$/i],
  ['junk', /^(junk|spam|junk e-?mail|nevy[žz][aá]dan[aá]( po[sš]ta)?)$/i],
  ['archive', /^(archive|archiv)$/i],
];

/** Map an IMAP SPECIAL-USE flag (or, as a fallback, a well-known folder name) to our enum. */
export function detectSpecialUse(specialUse: string | undefined, path: string, name: string): SpecialUse | null {
  if (specialUse) {
    const s = specialUse.replace('\\', '').toLowerCase();
    if (['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive', 'all', 'flagged'].includes(s)) return s as SpecialUse;
  }
  if (path.toUpperCase() === 'INBOX') return 'inbox';
  for (const [use, re] of NAME_HINTS) if (re.test(name)) return use;
  return null;
}
