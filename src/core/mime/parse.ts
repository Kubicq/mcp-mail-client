import { simpleParser, type AddressObject, type EmailAddress } from 'mailparser';
import type { Address, AttachmentInfo, MessageFlags, SpecialUse } from '../types.js';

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

export interface ParsedBody {
  text: string;
  html: string | null;
}

export async function parseSource(source: Buffer): Promise<ParsedBody> {
  const p = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  const html = typeof p.html === 'string' ? p.html : null;
  return { text: (p.text ?? '').trim(), html };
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
