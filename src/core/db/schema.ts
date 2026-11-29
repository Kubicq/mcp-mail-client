/** Ordered schema migrations. Never edit a shipped entry; append a new one instead. */
export const MIGRATIONS: string[] = [
  /* v1 */ `
  CREATE TABLE accounts (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    display_name  TEXT NOT NULL DEFAULT '',
    imap_json     TEXT NOT NULL,
    smtp_json     TEXT NOT NULL,
    signature     TEXT NOT NULL DEFAULT '',
    sync_enabled  INTEGER NOT NULL DEFAULT 1,
    settings_json TEXT NOT NULL,
    ai_policy_json TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE folders (
    id            INTEGER PRIMARY KEY,
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    path          TEXT NOT NULL,
    name          TEXT NOT NULL,
    delimiter     TEXT NOT NULL DEFAULT '/',
    special_use   TEXT,
    subscribed    INTEGER NOT NULL DEFAULT 1,
    uidvalidity   TEXT,
    highest_modseq TEXT,
    last_sync     TEXT,
    UNIQUE (account_id, path)
  );

  CREATE TABLE messages (
    id            INTEGER PRIMARY KEY,
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id     INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    uid           INTEGER NOT NULL,
    message_id    TEXT,
    in_reply_to   TEXT,
    references_json TEXT NOT NULL DEFAULT '[]',
    thread_id     TEXT NOT NULL,
    subject       TEXT NOT NULL DEFAULT '',
    from_name     TEXT NOT NULL DEFAULT '',
    from_addr     TEXT NOT NULL DEFAULT '',
    to_json       TEXT NOT NULL DEFAULT '[]',
    cc_json       TEXT NOT NULL DEFAULT '[]',
    bcc_json      TEXT NOT NULL DEFAULT '[]',
    reply_to_json TEXT NOT NULL DEFAULT '[]',
    date          TEXT NOT NULL,
    size          INTEGER NOT NULL DEFAULT 0,
    seen          INTEGER NOT NULL DEFAULT 0,
    flagged       INTEGER NOT NULL DEFAULT 0,
    answered      INTEGER NOT NULL DEFAULT 0,
    draft         INTEGER NOT NULL DEFAULT 0,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    has_attachments INTEGER NOT NULL DEFAULT 0,
    snippet       TEXT NOT NULL DEFAULT '',
    body_text     TEXT,
    body_html     TEXT,
    body_fetched  INTEGER NOT NULL DEFAULT 0,
    UNIQUE (folder_id, uid)
  );
  CREATE INDEX idx_messages_date ON messages(account_id, date DESC);
  CREATE INDEX idx_messages_folder_date ON messages(folder_id, date DESC);
  CREATE INDEX idx_messages_thread ON messages(account_id, thread_id);
  CREATE INDEX idx_messages_msgid ON messages(account_id, message_id);
  CREATE INDEX idx_messages_inreplyto ON messages(account_id, in_reply_to);

  CREATE TABLE attachments (
    id            INTEGER PRIMARY KEY,
    message_id    INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    filename      TEXT NOT NULL,
    content_type  TEXT NOT NULL,
    size          INTEGER NOT NULL DEFAULT 0,
    part_id       TEXT NOT NULL,
    inline        INTEGER NOT NULL DEFAULT 0,
    content_id    TEXT
  );
  CREATE INDEX idx_attachments_message ON attachments(message_id);

  -- Full-text index; rowid = messages.id. remove_diacritics 2 => "zluty" matches "žlutý".
  CREATE VIRTUAL TABLE messages_fts USING fts5(
    subject, addresses, body, attachments,
    tokenize = 'unicode61 remove_diacritics 2'
  );

  -- Append-only change feed: lets the UI and AI agents ask "what changed since cursor X".
  CREATE TABLE changes (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT NOT NULL,
    account_id    TEXT,
    kind          TEXT NOT NULL,
    entity_id     TEXT NOT NULL,
    data_json     TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX idx_changes_account ON changes(account_id, seq);
  `,
  /* v2: AI layer */ `
  -- Every mutation made by an AI agent (and by the user via UI/CLI), with what is needed to undo it.
  CREATE TABLE audit_log (
    id            INTEGER PRIMARY KEY,
    ts            TEXT NOT NULL,
    actor         TEXT NOT NULL,            -- 'ai' | 'user'
    client        TEXT NOT NULL DEFAULT '', -- MCP client name, e.g. "claude-code"
    action        TEXT NOT NULL,
    account_id    TEXT,
    args_json     TEXT NOT NULL DEFAULT '{}',
    result_json   TEXT NOT NULL DEFAULT '{}',
    status        TEXT NOT NULL,            -- 'ok' | 'denied' | 'error' | 'pending'
    undo_json     TEXT,                     -- null = cannot be undone
    undone_at     TEXT
  );
  CREATE INDEX idx_audit_ts ON audit_log(ts DESC);

  -- Messages the AI wants to send on accounts with level 'send_with_approval'.
  CREATE TABLE approvals (
    id            INTEGER PRIMARY KEY,
    created_at    TEXT NOT NULL,
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    client        TEXT NOT NULL DEFAULT '',
    kind          TEXT NOT NULL,            -- 'send'
    payload_json  TEXT NOT NULL,
    reason        TEXT NOT NULL DEFAULT '',
    status        TEXT NOT NULL,            -- 'pending' | 'approved' | 'rejected' | 'sent' | 'failed' | 'cancelled'
    decided_at    TEXT,
    result_json   TEXT
  );
  CREATE INDEX idx_approvals_status ON approvals(status, created_at);

  -- Local-only AI memory about a message or a whole thread (never written to the IMAP server).
  -- Keyed by Message-ID / thread id so it survives moves between folders.
  CREATE TABLE annotations (
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    scope         TEXT NOT NULL,            -- 'message' | 'thread'
    key           TEXT NOT NULL,            -- Message-ID or thread id
    summary       TEXT,
    priority      TEXT,                     -- 'urgent' | 'high' | 'normal' | 'low'
    category      TEXT,
    todo          TEXT,
    notes         TEXT,
    labels_json   TEXT NOT NULL DEFAULT '[]',
    remind_at     TEXT,
    updated_at    TEXT NOT NULL,
    updated_by    TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (account_id, scope, key)
  );
  CREATE INDEX idx_annotations_remind ON annotations(remind_at);
  `,
];
