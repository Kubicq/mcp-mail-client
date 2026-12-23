/** Shared domain types for the email core. Used by the CLI, the MCP server and the UI. */

export interface Address {
  name: string;
  address: string;
}

export interface ServerConfig {
  host: string;
  port: number;
  /** true = implicit TLS (993/465), false = plain/STARTTLS (143/587). */
  secure: boolean;
  user: string;
}

/** How much the AI (via MCP) may do on an account. Ordered from least to most permissive. */
export type AiPermissionLevel = 'read' | 'draft' | 'send_with_approval' | 'send';

export interface AiPolicy {
  level: AiPermissionLevel;
  /** May the AI move messages between folders (incl. archive). */
  allowMove: boolean;
  /** May the AI move messages to Trash. */
  allowTrash: boolean;
  /** May the AI permanently expunge messages. Off by default. */
  allowPermanentDelete: boolean;
}

export interface AccountSettings {
  /** On first sync of a folder, only download messages newer than this many days. 0 = all. */
  initialSyncDays: number;
  /** Periodic full sync interval (IDLE handles INBOX in real time). */
  syncIntervalMinutes: number;
  /** Bodies of messages larger than this are fetched lazily on first open. */
  maxBodyBytes: number;
  /** Append sent messages to the Sent folder (most non-Gmail servers need this). */
  saveSentCopy: boolean;
  /** Which folders to sync. */
  syncFolders: 'all' | 'subscribed' | string[];
  /** Permanently delete messages that have been in the Trash for this many days. 0 / unset = never. */
  trashRetentionDays?: number;
  /**
   * 'html' (default when unset): messages open as HTML and are sent as HTML with a plain-text alternative.
   * 'text': messages open as plain text and are sent as plain text only.
   */
  messageFormat?: 'html' | 'text';
  /** HTML signature for HTML messages; the plain-text alternative uses `signature` or this one as text. */
  signatureHtml?: string;
}

export interface Account {
  id: string;
  name: string;
  email: string;
  displayName: string;
  imap: ServerConfig;
  smtp: ServerConfig;
  signature: string;
  syncEnabled: boolean;
  settings: AccountSettings;
  aiPolicy: AiPolicy;
  createdAt: string;
}

export interface NewAccountInput {
  name?: string;
  email: string;
  displayName?: string;
  /** Omit both to discover them from the email address (autoconfig, DNS SRV, ISPDB, probing). */
  imap?: ServerConfig;
  smtp?: ServerConfig;
  imapPassword: string;
  /** Defaults to imapPassword. */
  smtpPassword?: string;
  signature?: string;
  settings?: Partial<AccountSettings>;
  aiPolicy?: Partial<AiPolicy>;
}

export type SpecialUse = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive' | 'all' | 'flagged';

export interface Folder {
  id: number;
  accountId: string;
  path: string;
  name: string;
  delimiter: string;
  specialUse: SpecialUse | null;
  subscribed: boolean;
  total: number;
  unread: number;
  lastSync: string | null;
}

export interface MessageFlags {
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  /** Custom IMAP keywords (tags), e.g. "$Label1", "work". */
  keywords: string[];
}

/**
 * How to leave a mailing list: from the List-Unsubscribe header (RFC 2369), `oneClick` when the
 * sender supports unsubscribing by one POST without a page (RFC 8058); `fromBody` when there is no
 * header and the link was found in the message text.
 */
export interface Unsubscribe {
  url?: string;
  mailto?: string;
  oneClick?: boolean;
  fromBody?: boolean;
}

/** What became of unsubscribing from a sender's newsletter. */
export interface UnsubscribeStatus {
  /** When it was asked for (or marked as finished by the user). */
  at: string;
  /** 'oneClick' = one POST, 'page' = the sender's web page, 'mail' = a message to its address. */
  method: 'oneClick' | 'page' | 'mail';
  /** 'pending' = the user has to finish it; 'still' = done, yet newsletters keep coming after the grace period. */
  state: 'done' | 'pending' | 'still';
  /** What the server answered ("HTTP 200"); empty when it was not asked. */
  detail: string;
  /** With 'still': date of the newest newsletter that came anyway. */
  lastAt?: string;
}

/** Where to follow the parcel a shipping e-mail is about. */
export interface Tracking {
  /** Carrier ("DPD", "Zásilkovna", …); empty when only the shop's tracking link is known. */
  carrier: string;
  url: string;
  /** Parcel number, when the link was built from it. */
  number?: string;
}

export type ReceiptKind = 'read' | 'deleted' | 'delivered' | 'delayed' | 'failed';

/** A read receipt (MDN) or delivery report (DSN) that came back for a sent message. */
export interface Receipt {
  kind: ReceiptKind;
  /** Recipient the receipt is about (address), may be empty. */
  by: string;
  date: string;
}

export interface MessageSummary {
  id: number;
  accountId: string;
  folder: string;
  folderSpecialUse: SpecialUse | null;
  uid: number;
  messageId: string | null;
  threadId: string;
  subject: string;
  from: Address | null;
  to: Address[];
  cc: Address[];
  date: string;
  flags: MessageFlags;
  hasAttachments: boolean;
  snippet: string;
  size: number;
  /** Receipts that came back for this message (hidden from the lists as messages of their own). */
  receipts?: Receipt[];
  /** A newsletter or mailing list: how to unsubscribe from it; null = not known to be one. */
  unsubscribe: Unsubscribe | null;
  /** Set when the user already unsubscribed from this sender. */
  unsubscribed?: UnsubscribeStatus;
  /** A shipping e-mail: where to follow the parcel; null = none found (or the body is not downloaded yet). */
  tracking: Tracking | null;
}

export interface AttachmentInfo {
  id: number;
  filename: string;
  contentType: string;
  size: number;
  partId: string;
  inline: boolean;
  contentId: string | null;
}

export interface MessageDetail extends MessageSummary {
  bcc: Address[];
  replyTo: Address[];
  inReplyTo: string | null;
  references: string[];
  text: string;
  html: string | null;
  attachments: AttachmentInfo[];
  bodyAvailable: boolean;
}

export interface SearchQuery {
  accountId?: string;
  /** Folder path or special-use name ("inbox", "sent", ...). */
  folder?: string;
  /** Full-text query over subject, addresses and body (diacritics-insensitive). */
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  /** ISO date/time, inclusive. */
  since?: string;
  /** ISO date/time, exclusive. */
  before?: string;
  unread?: boolean;
  flagged?: boolean;
  hasAttachment?: boolean;
  keyword?: string;
  threadId?: string;
  limit?: number;
  offset?: number;
  /** Direction: by date newest/oldest first; for the other sort keys newest = descending (Z–A, largest). */
  order?: 'newest' | 'oldest';
  /** What to sort by (default "date"). */
  sort?: SortKey;
}

export type SortKey = 'date' | 'from' | 'subject' | 'size';

export interface SearchResult {
  total: number;
  messages: MessageSummary[];
}

export type ChangeKind =
  | 'message.added'
  | 'message.updated'
  | 'message.removed'
  | 'folder.added'
  | 'folder.removed'
  | 'folder.renamed'
  | 'account.added'
  | 'account.updated'
  | 'account.removed'
  | 'message.sent'
  | 'playbook.updated'
  | 'annotation.updated'
  | 'settings.updated'
  /** A rule saved attachments to a folder on disk (data.paths). */
  | 'attachments.saved';

export interface Change {
  seq: number;
  ts: string;
  accountId: string | null;
  kind: ChangeKind;
  entityId: string;
  data: Record<string, unknown>;
}

export interface SendInput {
  accountId: string;
  to: (string | Address)[];
  cc?: (string | Address)[];
  bcc?: (string | Address)[];
  subject: string;
  text?: string;
  html?: string;
  /** Local message id this is a reply to; fills In-Reply-To/References and marks the original \Answered. */
  replyToMessageId?: number;
  attachments?: { filename: string; path?: string; content?: string | Buffer; contentType?: string; encoding?: 'base64' }[];
  /** Append the account signature to the text body. Default true. */
  includeSignature?: boolean;
  /** Ask the recipient's mail client for a read receipt (Disposition-Notification-To). */
  requestReadReceipt?: boolean;
  /** Ask the receiving server for a delivery receipt (SMTP DSN NOTIFY=SUCCESS); ignored by servers without DSN. */
  requestDeliveryReceipt?: boolean;
}

export interface SendResult {
  messageId: string;
  accepted: string[];
  rejected: string[];
  savedToSent: boolean;
}

export interface SyncReport {
  accountId: string;
  folders: number;
  added: number;
  updated: number;
  removed: number;
  errors: string[];
  durationMs: number;
}
