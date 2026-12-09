import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type Mail from 'nodemailer/lib/mailer/index.js';
import { randomUUID } from 'node:crypto';
import type { Account, Address, MessageDetail, SendInput } from '../types.js';

const toNm = (list: (string | Address)[] | undefined): Mail.Address[] | string[] | undefined =>
  list?.length
    ? (list.map((a) => (typeof a === 'string' ? { name: '', address: a } : { name: a.name, address: a.address })) as Mail.Address[])
    : undefined;

export function newMessageId(account: Account): string {
  const domain = account.email.split('@')[1] ?? 'localhost';
  return `${randomUUID()}@${domain}`;
}

// ------------------------------------------------------------------ text ⇄ HTML

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]!);
const linkify = (escaped: string) =>
  escaped.replace(/\b(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>').replace(
    /(^|[\s(])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g,
    '$1<a href="mailto:$2">$2</a>',
  );

const QUOTE_STYLE = 'margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:#555';

/** Plain text → HTML: line breaks kept, links clickable, "> " quoted lines as (nested) blockquotes. */
export function textToHtml(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    if (/^>/.test(lines[i]!)) {
      const block: string[] = [];
      while (i < lines.length && /^>/.test(lines[i]!)) block.push(lines[i++]!.replace(/^> ?/, ''));
      out.push(`<blockquote type="cite" style="${QUOTE_STYLE}">${textToHtml(block.join('\n'))}</blockquote>`);
    } else {
      const run: string[] = [];
      while (i < lines.length && !/^>/.test(lines[i]!)) run.push(linkify(escapeHtml(lines[i++]!)));
      out.push(run.join('<br>\n'));
    }
  }
  return out.join('\n');
}

/** HTML → readable plain text (for the text alternative of an HTML signature). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n')
    .replace(/<img[^>]*\balt=["']([^"']*)["'][^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Split a reply into what the user wrote and the quoted original ("Dne … napsal(a):" + "> " lines),
 * so the signature goes between them, like other mail clients do.
 */
export function splitQuote(text: string): { body: string; quote: string } {
  const m = /\n(?:Dne [^\n]*napsal\(a\):\s*\n|\n)(?=>)/.exec(text);
  if (!m) return { body: text, quote: '' };
  const rest = text.slice(m.index);
  // only a quote if everything after the header is quoted (or blank)
  const tail = rest.replace(/^\n(?:Dne [^\n]*napsal\(a\):\s*\n)?/, '');
  if (!tail.split('\n').every((l) => l === '' || l.startsWith('>'))) return { body: text, quote: '' };
  return { body: text.slice(0, m.index).replace(/\s+$/, ''), quote: rest.replace(/^\n+/, '') };
}

/**
 * The signature block of an HTML message written by a mail client that marks it (Thunderbird
 * "moz-signature", Gmail "gmail_signature", others "signature"): the element's inner HTML, or null.
 */
export function extractSignatureHtml(html: string): string | null {
  const open = /<(div|td|table|span)\b[^>]*\bclass\s*=\s*["'][^"']*\b(moz-signature|gmail_signature|signature)\b[^"']*["'][^>]*>/i.exec(html);
  if (!open) return null;
  const tag = open[1]!.toLowerCase();
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = open.index + open[0].length;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) {
      const inner = html.slice(open.index + open[0].length, m.index).trim();
      return inner || null;
    }
  }
  return null;
}

export const messageFormat = (account: Account) => account.settings.messageFormat ?? 'html';

/** The signature as plain text: the text signature, or the HTML one converted. */
export function plainSignature(account: Account): string {
  if (account.signature.trim()) return account.signature;
  const html = account.settings.signatureHtml?.trim();
  return html ? htmlToText(html) : '';
}

export function withSignature(text: string | undefined, account: Account, include: boolean | undefined): string | undefined {
  const sig = plainSignature(account);
  if (include === false || !sig.trim()) return text;
  const { body, quote } = splitQuote(text ?? '');
  return `${body}\n\n-- \n${sig}${quote ? `\n\n${quote}` : ''}`;
}

/**
 * The HTML part, or undefined for a text-only message. With messageFormat 'html' the text is converted
 * and the HTML signature (or the text one, converted) goes between the new text and the quote. A
 * caller-supplied html (e.g. from AI) is used as is, with the signature appended.
 */
export function htmlBody(input: Pick<SendInput, 'text' | 'html' | 'includeSignature'>, account: Account): string | undefined {
  const sigHtml =
    input.includeSignature === false
      ? ''
      : account.settings.signatureHtml?.trim() || (account.signature.trim() ? textToHtml(account.signature) : '');
  const sigBlock = sigHtml ? `<div class="signature" style="margin-top:12px">${sigHtml}</div>` : '';
  if (input.html) return `${input.html}${sigBlock}`;
  if (messageFormat(account) !== 'html') return undefined;
  const { body, quote } = splitQuote(input.text ?? '');
  const [header, ...quoted] = quote ? quote.split('\n') : [];
  const quoteHtml = quote
    ? header!.startsWith('>')
      ? `<br>${textToHtml(quote)}`
      : `<div style="margin-top:12px">${escapeHtml(header!)}</div>${textToHtml(quoted.join('\n'))}`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div style="font-family:'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.45">${textToHtml(body)}</div>${sigBlock}${quoteHtml}</body></html>`;
}

/** Build a complete RFC 5322 message. Used both for sending and for saving drafts/Sent copies. */
export async function buildRaw(
  account: Account,
  input: Omit<SendInput, 'accountId'>,
  original?: MessageDetail,
  opts: { messageId?: string; date?: Date } = {},
): Promise<{ raw: Buffer; wire: Buffer; messageId: string; envelope: { from: string; to: string[] } }> {
  const messageId = opts.messageId ?? newMessageId(account);
  const date = opts.date ?? new Date();
  let inReplyTo: string | undefined;
  let references: string[] | undefined;
  if (original?.messageId) {
    inReplyTo = `<${original.messageId}>`;
    references = [...original.references, original.messageId].map((r) => `<${r}>`);
  }
  const mail: Mail.Options = {
    from: { name: account.displayName || account.name, address: account.email },
    to: toNm(input.to),
    cc: toNm(input.cc),
    bcc: toNm(input.bcc),
    subject: input.subject,
    text: withSignature(input.text, account, input.includeSignature),
    html: htmlBody(input, account),
    attachments: input.attachments,
    messageId: `<${messageId}>`,
    inReplyTo,
    references,
    headers: {
      'X-Mailer': 'MCP Mail Client',
      ...(input.requestReadReceipt ? { 'Disposition-Notification-To': account.email } : {}),
    },
    date,
  };
  // Stored copy (Sent/Drafts) keeps Bcc; the wire copy never carries it (the SMTP envelope decides).
  const stored = new MailComposer(mail).compile();
  stored.keepBcc = true;
  const raw = await stored.build();
  const wire = await new MailComposer(mail).compile().build();
  const addrs = (l: (string | Address)[] | undefined) => (l ?? []).map((a) => (typeof a === 'string' ? a : a.address));
  return {
    raw,
    wire,
    messageId,
    envelope: { from: account.email, to: [...addrs(input.to), ...addrs(input.cc), ...addrs(input.bcc)] },
  };
}

export async function smtpSend(
  account: Account,
  password: string,
  raw: Buffer,
  envelope: { from: string; to: string[] },
  opts: { deliveryReceipt?: boolean; envid?: string } = {},
): Promise<{ accepted: string[]; rejected: string[] }> {
  const t = nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    auth: { user: account.smtp.user, pass: password },
  });
  try {
    // DSN: nodemailer adds NOTIFY/RET only when the server announces the DSN extension.
    const dsn = opts.deliveryReceipt ? { ret: 'HDRS', envid: opts.envid, notify: ['SUCCESS', 'FAILURE', 'DELAY'] } : undefined;
    const info = await t.sendMail({ envelope, raw, ...(dsn ? { dsn } : {}) } as Mail.Options);
    const s = (l: unknown[]) => l.map((x) => (typeof x === 'string' ? x : ((x as Mail.Address).address ?? String(x))));
    return { accepted: s(info.accepted), rejected: s(info.rejected) };
  } finally {
    t.close();
  }
}

export async function smtpVerify(account: Account, password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    auth: { user: account.smtp.user, pass: password },
  });
  try {
    await t.verify();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    t.close();
  }
}
