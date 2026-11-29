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

export function withSignature(text: string | undefined, account: Account, include: boolean | undefined): string | undefined {
  if (include === false || !account.signature.trim()) return text;
  return `${text ?? ''}\n\n-- \n${account.signature}`;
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
    html: input.html,
    attachments: input.attachments,
    messageId: `<${messageId}>`,
    inReplyTo,
    references,
    headers: { 'X-Mailer': 'MCP Mail Client' },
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
): Promise<{ accepted: string[]; rejected: string[] }> {
  const t = nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    auth: { user: account.smtp.user, pass: password },
  });
  try {
    const info = await t.sendMail({ envelope, raw });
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
