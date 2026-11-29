#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { EmailCore, defaultDataDir, type AiPermissionLevel, type MessageSummary, type ServerConfig } from '../core/index.js';
import { decideApproval } from '../core/agent.js';
import { DEFAULT_PORT, mcpToken, runStdio, startHttpServer } from '../mcp/transport.js';
import { fileURLToPath } from 'node:url';

const HELP = `MCP Mail Client – CLI

Usage: emailapp <command> [options]   (alias: mcp-mail-client; add --json for machine-readable output)

Accounts
  account add --email E [--imap-host H] [--imap-port 993] [--imap-insecure] [--user U]
              [--smtp-host H] [--smtp-port 465] [--smtp-starttls] [--name N] [--display-name D]
              [--password-stdin] [--skip-verify] [--days 90]
              Without --imap-host the servers are discovered (autoconfig, DNS SRV, ISPDB).
              Password: --password-stdin, env EMAILAPP_PASSWORD, or an interactive prompt.
  account list
  account test <accountId>
  account remove <accountId>
  account policy <accountId> [--level read|draft|send_with_approval|send]
                 [--move on|off] [--trash on|off] [--delete on|off]

Mail
  sync [--account A]                 one-shot sync of all (or one) account
  watch                              keep syncing (IMAP IDLE + interval), print changes
  folders <accountId>
  search [--account A] [--folder inbox] [--text T] [--from F] [--to T] [--subject S]
         [--since 2026-01-01] [--before D] [--unread] [--flagged] [--attachments] [--limit 20]
  show <messageId> [--html]
  thread <messageId>
  attachment <attachmentId> --out <file>
  flag <id...> [--seen|--unseen] [--flagged|--unflagged] [--tag T] [--untag T]
  move <id...> --to <folder>
  trash <id...> | archive <id...> | junk <id...>
  send  --account A --to a@b[,c@d] [--cc ..] [--bcc ..] --subject S --text T [--reply-to <id>]
  draft --account A --to ... --subject S --text T [--reply-to <id>]
  changes [--since 0] [--account A]

AI / MCP
  serve [--port 47110]               headless daemon: background sync + MCP over HTTP (127.0.0.1)
  mcp                                MCP over stdio (relays to a running daemon, else runs in-process)
  mcp-config                         print config snippets for Claude Code / Claude Desktop
  approvals [list|approve <id>|reject <id>]   sends queued by the AI
  audit [--limit 30]                 recent AI and user actions

Data dir: %APPDATA%\\emailApp (override with EMAILAPP_DATA_DIR).`;

const { values: o, positionals: pos } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    account: { type: 'string', short: 'a' },
    email: { type: 'string' },
    name: { type: 'string' },
    'display-name': { type: 'string' },
    user: { type: 'string' },
    'imap-host': { type: 'string' },
    'imap-port': { type: 'string' },
    'imap-insecure': { type: 'boolean' },
    'smtp-host': { type: 'string' },
    'smtp-port': { type: 'string' },
    'smtp-starttls': { type: 'boolean' },
    'password-stdin': { type: 'boolean' },
    'skip-verify': { type: 'boolean' },
    days: { type: 'string' },
    folder: { type: 'string' },
    text: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    cc: { type: 'string' },
    bcc: { type: 'string' },
    subject: { type: 'string' },
    since: { type: 'string' },
    before: { type: 'string' },
    unread: { type: 'boolean' },
    flagged: { type: 'boolean' },
    unflagged: { type: 'boolean' },
    seen: { type: 'boolean' },
    unseen: { type: 'boolean' },
    tag: { type: 'string' },
    untag: { type: 'string' },
    attachments: { type: 'boolean' },
    limit: { type: 'string' },
    html: { type: 'boolean' },
    out: { type: 'string' },
    'reply-to': { type: 'string' },
    port: { type: 'string' },
    level: { type: 'string' },
    move: { type: 'string' },
    trash: { type: 'string' },
    delete: { type: 'string' },
  },
});

const out = (data: unknown, human?: () => void) => {
  if (o.json || !human) console.log(JSON.stringify(data, null, 2));
  else human();
};

const ids = (list: string[]) => {
  const n = list.map(Number);
  if (!n.length || n.some((x) => !Number.isInteger(x))) throw new Error('Expected one or more numeric message ids');
  return n;
};

const list = (s: string | undefined) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

async function readPassword(): Promise<string> {
  if (process.env['EMAILAPP_PASSWORD']) return process.env['EMAILAPP_PASSWORD'];
  if (o['password-stdin']) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  if (!process.stdin.isTTY) throw new Error('No password: use --password-stdin or EMAILAPP_PASSWORD');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const anyRl = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
  let muted = false;
  anyRl._writeToOutput = (s: string) => {
    if (!muted || s.includes('\n')) anyRl.output.write(s);
  };
  return new Promise((resolve) => {
    rl.question('Password: ', (p) => {
      rl.close();
      process.stdout.write('\n');
      resolve(p);
    });
    muted = true;
  });
}

const fmtMsg = (m: MessageSummary) => {
  const flags = `${m.flags.seen ? ' ' : '●'}${m.flags.flagged ? '★' : ' '}${m.hasAttachments ? '@' : ' '}`;
  const from = (m.from?.name || m.from?.address || '').slice(0, 24).padEnd(24);
  return `${String(m.id).padStart(6)} ${flags} ${m.date.slice(0, 16).replace('T', ' ')}  ${from}  ${m.subject}`;
};

async function main() {
  const [cmd, sub, ...rest] = pos;
  if (!cmd || o.help) {
    console.log(HELP);
    return;
  }
  const log = (m: string, e?: unknown) => console.error(m, e ?? '');
  if (cmd === 'mcp') {
    // stdout belongs to the MCP protocol from here on.
    await runStdio(defaultDataDir(), () => new EmailCore({ log }));
    return;
  }
  const core = new EmailCore({ log });
  try {
    switch (cmd) {
      case 'account':
        await accountCmd(core, sub, rest);
        break;
      case 'sync': {
        const r = await core.sync(o.account);
        out(r, () =>
          r.forEach((x) =>
            console.log(
              `${x.accountId}: ${x.folders} folders, +${x.added} ~${x.updated} -${x.removed} in ${x.durationMs} ms` +
                (x.errors.length ? `\n  errors: ${x.errors.join('\n  ')}` : ''),
            ),
          ),
        );
        break;
      }
      case 'watch': {
        core.on('change', (c) => console.log(JSON.stringify(c)));
        core.startSync();
        console.error('Watching for changes (Ctrl+C to stop)...');
        await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
        break;
      }
      case 'folders': {
        const f = core.listFolders(need(sub, 'accountId'));
        out(f, () => f.forEach((x) => console.log(`${x.path.padEnd(32)} ${(x.specialUse ?? '').padEnd(8)} ${x.unread}/${x.total}`)));
        break;
      }
      case 'search': {
        const r = core.search({
          accountId: o.account,
          folder: o.folder,
          text: o.text,
          from: o.from,
          to: o.to,
          subject: o.subject,
          since: o.since,
          before: o.before,
          unread: o.unread,
          flagged: o.flagged,
          hasAttachment: o.attachments,
          limit: o.limit ? Number(o.limit) : 20,
        });
        out(r, () => {
          r.messages.forEach((m) => console.log(fmtMsg(m)));
          console.log(`-- ${r.messages.length} of ${r.total}`);
        });
        break;
      }
      case 'show': {
        const m = await core.getMessage(ids([need(sub, 'messageId')])[0]!);
        out(m, () => {
          console.log(`From:    ${m.from ? `${m.from.name} <${m.from.address}>` : ''}`);
          console.log(`To:      ${m.to.map((a) => a.address).join(', ')}`);
          if (m.cc.length) console.log(`Cc:      ${m.cc.map((a) => a.address).join(', ')}`);
          console.log(`Date:    ${m.date}\nSubject: ${m.subject}\nFolder:  ${m.folder}  thread=${m.threadId}`);
          m.attachments.forEach((a) => console.log(`Attach:  [${a.id}] ${a.filename} (${a.contentType}, ${a.size} B)`));
          console.log(`\n${o.html && m.html ? m.html : m.text}`);
        });
        break;
      }
      case 'thread': {
        const t = await core.getThread(ids([need(sub, 'messageId')])[0]!);
        out(t, () => t.forEach((m) => console.log(`${fmtMsg(m)}\n${m.text.slice(0, 400)}\n`)));
        break;
      }
      case 'attachment': {
        const a = await core.getAttachment(ids([need(sub, 'attachmentId')])[0]!);
        const file = o.out ?? a.filename;
        writeFileSync(file, a.content);
        out({ file, size: a.content.length }, () => console.log(`Saved ${file} (${a.content.length} B)`));
        break;
      }
      case 'flag': {
        const list_ = ids([sub, ...rest].filter((x): x is string => !!x));
        await core.setFlags(list_, {
          seen: o.seen ? true : o.unseen ? false : undefined,
          flagged: o.flagged ? true : o.unflagged ? false : undefined,
          addKeywords: list(o.tag),
          removeKeywords: list(o.untag),
        });
        out({ ok: true }, () => console.log('OK'));
        break;
      }
      case 'move':
        await core.move(ids([sub, ...rest].filter((x): x is string => !!x)), need(o.to, '--to'));
        out({ ok: true }, () => console.log('OK'));
        break;
      case 'trash':
      case 'archive':
      case 'junk': {
        const list_ = ids([sub, ...rest].filter((x): x is string => !!x));
        await (cmd === 'trash' ? core.trash(list_) : cmd === 'archive' ? core.archive(list_) : core.markJunk(list_));
        out({ ok: true }, () => console.log('OK'));
        break;
      }
      case 'send':
      case 'draft': {
        const input = {
          accountId: need(o.account, '--account'),
          to: list(o.to) ?? [],
          cc: list(o.cc),
          bcc: list(o.bcc),
          subject: o.subject ?? '',
          text: o.text ?? '',
          replyToMessageId: o['reply-to'] ? Number(o['reply-to']) : undefined,
        };
        const r = cmd === 'send' ? await core.send(input) : await core.saveDraft(input);
        out(r, () => console.log(cmd === 'send' ? `Sent <${r.messageId}>` : `Draft saved <${r.messageId}>`));
        break;
      }
      case 'serve': {
        core.startSync();
        const http = await startHttpServer(core, { port: o.port ? Number(o.port) : DEFAULT_PORT });
        console.error(`MCP Mail Client daemon: MCP at ${http.info.url} (token: emailapp mcp-config), syncing ${core.listAccounts().length} account(s). Ctrl+C to stop.`);
        await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
        await http.close();
        break;
      }
      case 'mcp-config': {
        const script = fileURLToPath(new URL('./index.js', import.meta.url));
        const token = mcpToken(core.dataDir);
        const url = `http://127.0.0.1:${o.port ?? DEFAULT_PORT}/mcp`;
        const cfg = {
          stdio: { mcpServers: { 'mcp-mail-client': { command: process.execPath, args: [script, 'mcp'] } } },
          http: { mcpServers: { 'mcp-mail-client': { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } },
          claudeCode: {
            stdio: `claude mcp add mcp-mail-client -- "${process.execPath}" "${script}" mcp`,
            http: `claude mcp add --transport http mcp-mail-client ${url} --header "Authorization: Bearer ${token}"`,
          },
        };
        out(cfg, () => {
          console.log('# Claude Code (stdio, recommended):');
          console.log(cfg.claudeCode.stdio);
          console.log('\n# Claude Code (HTTP, needs `emailapp serve` or the desktop app running):');
          console.log(cfg.claudeCode.http);
          console.log('\n# Claude Desktop – claude_desktop_config.json:');
          console.log(JSON.stringify(cfg.stdio, null, 2));
        });
        break;
      }
      case 'approvals': {
        if (sub === 'approve' || sub === 'reject') {
          const r = await decideApproval(core, ids([need(rest[0], 'approvalId')])[0]!, sub === 'approve');
          out(r, () => console.log(`Approval ${r.id}: ${r.status}${r.result ? ` ${JSON.stringify(r.result)}` : ''}`));
          break;
        }
        const l = core.ai.listApprovals(sub === 'all' ? undefined : 'pending');
        out(l, () => {
          if (!l.length) console.log('No pending approvals');
          l.forEach((a) =>
            console.log(
              [
                `#${a.id} [${a.status}] ${a.createdAt.slice(0, 16)} ${a.client}`,
                `   To: ${JSON.stringify(a.payload['to'])}`,
                `   Subject: ${a.payload['subject']}`,
                `   Reason: ${a.reason || '-'}`,
                ...String(a.payload['text'] ?? '').slice(0, 300).split('\n').map((l) => `   ${l}`),
              ].join('\n'),
            ),
          );
        });
        break;
      }
      case 'audit': {
        const l = core.ai.listAudit({ limit: o.limit ? Number(o.limit) : 30 });
        out(l, () => l.forEach((e) => console.log(`#${e.id} ${e.ts.slice(0, 19)} ${e.actor}/${e.client} ${e.action} [${e.status}]${e.undoable ? ' (undoable)' : ''}${e.undoneAt ? ' (undone)' : ''}`)));
        break;
      }
      case 'changes': {
        const r = core.changesSince(Number(o.since ?? 0), { accountId: o.account, limit: o.limit ? Number(o.limit) : 100 });
        out(r);
        break;
      }
      default:
        console.error(`Unknown command "${cmd}"\n`);
        console.log(HELP);
        process.exitCode = 2;
    }
  } finally {
    await core.close();
  }
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === '') throw new Error(`Missing ${what}`);
  return v;
}

async function accountCmd(core: EmailCore, sub: string | undefined, rest: string[]) {
  switch (sub) {
    case 'add': {
      const email = need(o.email, '--email');
      const user = o.user ?? email;
      const imapHost = o['imap-host'];
      let imap: ServerConfig | undefined;
      let smtp: ServerConfig | undefined;
      if (imapHost) {
        const imapSecure = !o['imap-insecure'];
        imap = { host: imapHost, port: Number(o['imap-port'] ?? (imapSecure ? 993 : 143)), secure: imapSecure, user };
        const smtpSecure = !o['smtp-starttls'];
        smtp = {
          host: o['smtp-host'] ?? imapHost.replace(/^imap\./, 'smtp.'),
          port: Number(o['smtp-port'] ?? (smtpSecure ? 465 : 587)),
          secure: smtpSecure,
          user,
        };
      }
      const password = await readPassword();
      const a = await core.addAccount(
        {
          email,
          name: o.name,
          displayName: o['display-name'],
          imap,
          smtp,
          imapPassword: password,
          settings: o.days ? { initialSyncDays: Number(o.days) } : undefined,
        },
        { skipVerify: o['skip-verify'] },
      );
      out(a, () => {
        if (a.discoveredVia) console.log(`Servers found via ${a.discoveredVia}: IMAP ${a.imap.host}:${a.imap.port}, SMTP ${a.smtp.host}:${a.smtp.port}`);
        console.log(`Added ${a.id} (${a.email}). Run: emailapp sync --account ${a.id}`);
      });
      break;
    }
    case 'list': {
      const l = core.listAccounts();
      out(l, () =>
        l.forEach((a) => console.log(`${a.id}  ${a.email.padEnd(32)} ${a.imap.host}:${a.imap.port}  AI=${a.aiPolicy.level}`)),
      );
      break;
    }
    case 'test': {
      const r = await core.testAccount(need(rest[0], 'accountId'));
      out(r, () => console.log(`IMAP: ${r.imap.ok ? 'OK' : r.imap.error}\nSMTP: ${r.smtp.ok ? 'OK' : r.smtp.error}`));
      break;
    }
    case 'policy': {
      const id = need(rest[0], 'accountId');
      const onOff = (v: string | undefined) => (v === undefined ? undefined : ['on', 'true', '1', 'yes'].includes(v.toLowerCase()));
      const levels: AiPermissionLevel[] = ['read', 'draft', 'send_with_approval', 'send'];
      if (o.level && !levels.includes(o.level as AiPermissionLevel)) throw new Error(`--level must be one of ${levels.join(', ')}`);
      const patch = {
        level: o.level as AiPermissionLevel | undefined,
        allowMove: onOff(o.move),
        allowTrash: onOff(o.trash),
        allowPermanentDelete: onOff(o.delete),
      };
      const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      const a = Object.keys(clean).length ? await core.updateAccount(id, { aiPolicy: clean }) : core.getAccount(id);
      out(a.aiPolicy, () => console.log(JSON.stringify(a.aiPolicy, null, 2)));
      break;
    }
    case 'remove':
      await core.removeAccount(need(rest[0], 'accountId'));
      out({ ok: true }, () => console.log('Removed'));
      break;
    default:
      throw new Error('Usage: account add|list|test|policy|remove');
  }
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exitCode = 1;
});
