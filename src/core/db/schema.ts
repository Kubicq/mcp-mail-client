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
  /* v3: playbook – user's guidelines for AI, mail rules, AI proposals, version history */ `
  CREATE TABLE guidelines (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    body          TEXT NOT NULL DEFAULT '',
    scope         TEXT NOT NULL DEFAULT 'global',  -- 'global' | 'account' | 'contact'
    scope_value   TEXT,                            -- account id, or e-mail / "@domain"
    enabled       INTEGER NOT NULL DEFAULT 1,
    version       INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    updated_by    TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE rules (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    account_id    TEXT,                            -- null = all accounts
    enabled       INTEGER NOT NULL DEFAULT 1,
    match         TEXT NOT NULL DEFAULT 'all',     -- 'all' | 'any'
    conditions_json TEXT NOT NULL DEFAULT '[]',
    actions_json  TEXT NOT NULL DEFAULT '[]',
    stop          INTEGER NOT NULL DEFAULT 0,
    hits          INTEGER NOT NULL DEFAULT 0,
    last_hit_at   TEXT,
    version       INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    updated_by    TEXT NOT NULL DEFAULT ''
  );

  -- Changes the AI proposes to guidelines/rules; applied only when the user approves.
  CREATE TABLE proposals (
    id            INTEGER PRIMARY KEY,
    created_at    TEXT NOT NULL,
    client        TEXT NOT NULL DEFAULT '',
    kind          TEXT NOT NULL,                   -- 'guideline' | 'rule'
    op            TEXT NOT NULL,                   -- 'create' | 'update' | 'delete'
    target_id     INTEGER,
    payload_json  TEXT NOT NULL DEFAULT '{}',
    before_json   TEXT,
    reason        TEXT NOT NULL DEFAULT '',
    status        TEXT NOT NULL,                   -- 'pending' | 'approved' | 'rejected' | 'cancelled' | 'failed'
    decided_at    TEXT,
    result_json   TEXT
  );
  CREATE INDEX idx_proposals_status ON proposals(status, created_at);

  -- Every saved version of a guideline or rule (snapshot), for history and restore.
  CREATE TABLE playbook_history (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,                   -- 'guideline' | 'rule'
    entity_id     INTEGER NOT NULL,
    version       INTEGER NOT NULL,
    snapshot_json TEXT,                            -- null = deleted
    changed_at    TEXT NOT NULL,
    changed_by    TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_playbook_history ON playbook_history(kind, entity_id, version);
  `,
  /* v4: since when a message is in its current folder (automatic emptying of the trash) */ `
  ALTER TABLE messages ADD COLUMN folder_since TEXT;
  UPDATE messages SET folder_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
  CREATE INDEX idx_messages_folder_since ON messages(folder_id, folder_since);
  `,
  /* v5: what the user does with inbox mail (local only), for suggesting rules; app-wide settings */ `
  CREATE TABLE user_actions (
    id            INTEGER PRIMARY KEY,
    at            TEXT NOT NULL,
    account_id    TEXT NOT NULL,
    message_id    INTEGER NOT NULL,
    action        TEXT NOT NULL,                   -- 'move' | 'flag'
    target        TEXT NOT NULL,                   -- 'trash' | 'archive' | 'junk' | folder path | 'flag'
    from_addr     TEXT NOT NULL,
    from_domain   TEXT NOT NULL,
    subject       TEXT NOT NULL DEFAULT '',
    was_seen      INTEGER NOT NULL DEFAULT 0,      -- had the user opened it before acting?
    age_hours     REAL NOT NULL DEFAULT 0,         -- how long after it arrived
    undone        INTEGER NOT NULL DEFAULT 0       -- moved back soon after: not a habit
  );
  CREATE INDEX idx_user_actions_msg ON user_actions(message_id, at);
  CREATE INDEX idx_user_actions_at ON user_actions(at);

  CREATE TABLE habit_dismissed (
    key           TEXT PRIMARY KEY,
    at            TEXT NOT NULL
  );

  CREATE TABLE app_settings (
    key           TEXT PRIMARY KEY,
    value         TEXT NOT NULL
  );
  `,
  /* v6: sharing guidelines, rules and AI settings between computers (a synced folder) */ `
  ALTER TABLE guidelines ADD COLUMN uid TEXT;
  ALTER TABLE rules ADD COLUMN uid TEXT;
  UPDATE guidelines SET uid = lower(hex(randomblob(12))) WHERE uid IS NULL;
  UPDATE rules SET uid = lower(hex(randomblob(12))) WHERE uid IS NULL;
  CREATE UNIQUE INDEX idx_guidelines_uid ON guidelines(uid);
  CREATE UNIQUE INDEX idx_rules_uid ON rules(uid);

  -- Deleted guidelines/rules, so the deletion reaches the other computers.
  CREATE TABLE sync_tombstones (
    kind          TEXT NOT NULL,                   -- 'guideline' | 'rule'
    uid           TEXT NOT NULL,
    deleted_at    TEXT NOT NULL,
    PRIMARY KEY (kind, uid)
  );

  -- When the shared part of an account's settings (AI permissions, signature, trash) was last edited
  -- here; null = never (then another computer's version wins).
  ALTER TABLE accounts ADD COLUMN prefs_updated_at TEXT;
  `,
  /* v7: notes – finished todos, reminders already shown on this computer */ `
  ALTER TABLE annotations ADD COLUMN todo_done_at TEXT;
  ALTER TABLE annotations ADD COLUMN reminded_at TEXT;
  `,
  /* v8: pictures of senders (own ones per address/domain, automatically found company logos) */ `
  CREATE TABLE avatars (
    key           TEXT PRIMARY KEY,                -- 'addr:<email>' | 'domain:<domain>' | 'auto:<domain>'
    image         TEXT,                            -- data: URL; null = none found / removed
    source        TEXT NOT NULL,                   -- 'manual' | 'removed' | 'bimi' | 'site' | 'none'
    updated_at    TEXT NOT NULL
  );
  `,
  /* v9: highest UID ever downloaded per folder: tells new mail (notify, rules) from older mail filled in later */ `
  ALTER TABLE folders ADD COLUMN seen_uid INTEGER NOT NULL DEFAULT 0;
  UPDATE folders SET seen_uid = COALESCE((SELECT MAX(uid) FROM messages WHERE messages.folder_id = folders.id), 0);
  `,
  /* v10: read and delivery receipts: kept off the message lists, shown on the message they confirm */ `
  ALTER TABLE messages ADD COLUMN receipt_for TEXT;   -- Message-ID of the confirmed message; null = ordinary mail
  ALTER TABLE messages ADD COLUMN receipt_kind TEXT;  -- 'read' | 'deleted' | 'delivered' | 'delayed' | 'failed'
  ALTER TABLE messages ADD COLUMN receipt_by TEXT;    -- recipient(s) the receipt is about
  CREATE INDEX idx_messages_receipt_for ON messages(account_id, receipt_for);
  `,
  /* v11: receipts kept on their own, so the receipt messages can be cleared away from the server */ `
  CREATE TABLE receipts (
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    message_id    TEXT NOT NULL,   -- Message-ID of the confirmed message
    kind          TEXT NOT NULL,
    recipient     TEXT NOT NULL DEFAULT '',
    date          TEXT NOT NULL,
    UNIQUE (account_id, message_id, kind, recipient, date)
  );
  INSERT OR IGNORE INTO receipts (account_id, message_id, kind, recipient, date)
    SELECT account_id, receipt_for, receipt_kind, COALESCE(receipt_by, ''), date FROM messages WHERE receipt_for IS NOT NULL;
  `,
  /* v12: how to unsubscribe from a newsletter (List-Unsubscribe header, else a link in the text) */ `
  -- JSON Unsubscribe; '{}' = looked, none; null = not looked yet (filled in from the body later)
  ALTER TABLE messages ADD COLUMN unsubscribe_json TEXT;
  `,
  /* v13: parcel tracking link of a shipping e-mail (DPD, PPL, Zásilkovna, …) */ `
  -- JSON Tracking; '{}' = looked, none; null = not looked yet (filled in from the body later)
  ALTER TABLE messages ADD COLUMN tracking_json TEXT;
  `,
  /* v14: newsletters unsubscribed from, to tell whether it worked */ `
  CREATE TABLE unsubscribes (
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    address       TEXT NOT NULL,   -- the newsletter's sender, lower case
    at            TEXT NOT NULL,   -- when it was asked for (or marked as finished)
    method        TEXT NOT NULL,   -- 'oneClick' | 'page' | 'mail'
    state         TEXT NOT NULL,   -- 'done' = sent or confirmed by the user | 'pending' = the user has to finish it
    target        TEXT NOT NULL,   -- the web address or mail address used
    detail        TEXT NOT NULL DEFAULT '',  -- what the server answered, e.g. 'HTTP 200'
    PRIMARY KEY (account_id, address)
  );
  `,
];
