import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { EmailCore } from '../core/core.js';
import { createMcpServer, SERVER_NAME, SERVER_VERSION } from './server.js';

export const DEFAULT_PORT = 47110;

export interface DaemonInfo {
  pid: number;
  port: number;
  url: string;
  startedAt: string;
}

/** Stable bearer token for the local HTTP endpoint, created on first use. */
export function mcpToken(dataDir: string): string {
  const file = join(dataDir, 'mcp-token');
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('base64url'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8').trim();
}

const daemonFile = (dataDir: string) => join(dataDir, 'daemon.json');

export function readDaemonInfo(dataDir: string): DaemonInfo | null {
  try {
    return JSON.parse(readFileSync(daemonFile(dataDir), 'utf8')) as DaemonInfo;
  } catch {
    return null;
  }
}

function tokenOk(req: IncomingMessage, token: string): boolean {
  const h = req.headers['authorization'] ?? '';
  const got = Buffer.from(h.startsWith('Bearer ') ? h.slice(7) : '');
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Reject browser pages on other origins (DNS rebinding / CSRF against localhost). */
function originOk(req: IncomingMessage): boolean {
  const origin = req.headers['origin'];
  if (!origin) return true;
  try {
    const host = new URL(origin).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Local MCP endpoint over Streamable HTTP at http://127.0.0.1:<port>/mcp, protected by a bearer token.
 * Several AI clients can be connected at once; each session gets its own McpServer over the shared core.
 */
export async function startHttpServer(core: EmailCore, opts: { port?: number; host?: string; token?: string; writeDaemonFile?: boolean } = {}) {
  const token = opts.token ?? mcpToken(core.dataDir);
  const host = opts.host ?? '127.0.0.1';
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}`);
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, name: SERVER_NAME, version: SERVER_VERSION }));
      return;
    }
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (!originOk(req)) {
      res.writeHead(403).end('Forbidden origin');
      return;
    }
    if (!tokenOk(req, token)) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end('Unauthorized');
      return;
    }
    try {
      const sid = req.headers['mcp-session-id'];
      let transport = typeof sid === 'string' ? sessions.get(sid) : undefined;
      if (!transport) {
        if (sid) {
          res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
          return;
        }
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, t);
          },
        });
        t.onclose = () => {
          if (t.sessionId) sessions.delete(t.sessionId);
        };
        await createMcpServer(core, { client: 'http' }).connect(t);
        transport = t;
      }
      await transport.handleRequest(req, res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end((e as Error).message);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? DEFAULT_PORT, host, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? DEFAULT_PORT);
  const info: DaemonInfo = { pid: process.pid, port, url: `http://${host}:${port}/mcp`, startedAt: new Date().toISOString() };
  if (opts.writeDaemonFile !== false) writeFileSync(daemonFile(core.dataDir), JSON.stringify(info, null, 2));

  return {
    info,
    token,
    async close() {
      for (const t of sessions.values()) await t.close().catch(() => undefined);
      await new Promise<void>((r) => server.close(() => r()));
      const cur = readDaemonInfo(core.dataDir);
      if (opts.writeDaemonFile !== false && cur?.pid === process.pid) rmSync(daemonFile(core.dataDir), { force: true });
    },
  };
}

/** Is an emailApp daemon (desktop app or `emailapp serve`) listening? */
export async function findRunningDaemon(dataDir: string): Promise<DaemonInfo | null> {
  const info = readDaemonInfo(dataDir);
  if (!info) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${info.port}/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? info : null;
  } catch {
    return null;
  }
}

type RpcMessage = JSONRPCMessage & { id?: string | number; method?: string };

/**
 * The daemon was restarted (desktop app relaunched, `emailapp serve` rerun): either it forgot our MCP
 * session (404 "Session not found") or nothing listens on the old port any more (fetch failed).
 */
function isLostSession(e: unknown): boolean {
  const err = e as { code?: number; message?: string; cause?: { code?: string } };
  return (
    err?.code === 404 ||
    /session not found|fetch failed|ECONNREFUSED/i.test(err?.message ?? '') ||
    err?.cause?.code === 'ECONNREFUSED'
  );
}

/**
 * Relay stdio ⇄ daemon HTTP. The MCP client handshakes once, at spawn; if the daemon restarts later,
 * its sessions are gone and every request would fail with "Session not found". So we keep the
 * client's handshake and, on a lost session, reconnect (the port may have changed too), replay the
 * handshake and resend the request: the client never notices.
 */
export async function relayToDaemon(stdio: StdioServerTransport, dataDir: string, first: DaemonInfo): Promise<void> {
  let initRequest: RpcMessage | null = null;
  let initialized: RpcMessage | null = null;
  let http: StreamableHTTPClientTransport;
  let reconnecting: Promise<void> | null = null;
  const replayIds = new Set<string | number>();

  const open = async (info: DaemonInfo) => {
    const t = new StreamableHTTPClientTransport(new URL(info.url), {
      requestInit: { headers: { Authorization: `Bearer ${mcpToken(dataDir)}` } },
    });
    t.onmessage = (m) => {
      const id = (m as RpcMessage).id;
      // The response to a replayed initialize is ours, not the client's.
      if (id !== undefined && replayIds.delete(id)) return;
      void stdio.send(m);
    };
    t.onerror = (e) => process.stderr.write(`MCP Mail Client bridge: ${e.message}\n`);
    await t.start();
    http = t;
  };

  const reconnect = () =>
    (reconnecting ??= (async () => {
      const old = http;
      await old.close().catch(() => undefined);
      const info = await findRunningDaemon(dataDir);
      if (!info) throw new Error('MCP Mail Client is not running (start the desktop app or `emailapp serve`)');
      await open(info);
      if (initRequest) {
        const id = `bridge-reinit-${Date.now()}`;
        replayIds.add(id);
        await http.send({ ...initRequest, id } as JSONRPCMessage);
      }
      if (initialized) await http.send(initialized as JSONRPCMessage);
      process.stderr.write(`MCP Mail Client: daemon restarted, reconnected at ${info.url}\n`);
    })().finally(() => {
      reconnecting = null;
    }));

  const forward = async (m: RpcMessage) => {
    if (reconnecting) await reconnecting;
    try {
      await http.send(m as JSONRPCMessage);
    } catch (e) {
      if (!isLostSession(e) || m.method === 'initialize') throw e;
      await reconnect();
      await http.send(m as JSONRPCMessage);
    }
  };

  stdio.onmessage = (raw) => {
    const m = raw as RpcMessage;
    if (m.method === 'initialize') initRequest = m;
    if (m.method === 'notifications/initialized') initialized = m;
    forward(m).catch((e: Error) => {
      if (m.id !== undefined) void stdio.send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: `MCP Mail Client daemon: ${e.message}` } });
    });
  };
  stdio.onclose = () => void http.close();
  await open(first);
  await stdio.start();
  process.stderr.write(`MCP Mail Client: relaying to running instance at ${first.url}\n`);
}

/**
 * stdio entry point for MCP clients that spawn a process (Claude Desktop, Claude Code).
 * If the desktop app / daemon is already running we only relay JSON-RPC to it, so there is a single
 * owner of the IMAP connections. Otherwise we run the core in this process.
 */
export async function runStdio(dataDir: string, makeCore: () => EmailCore): Promise<void> {
  const stdio = new StdioServerTransport();
  const daemon = await findRunningDaemon(dataDir);
  if (daemon) {
    await relayToDaemon(stdio, dataDir, daemon);
    return;
  }
  const core = makeCore();
  core.startSync();
  await createMcpServer(core, { client: 'stdio' }).connect(stdio);
  stdio.onclose = () => void core.close().finally(() => process.exit(0));
  process.stderr.write('MCP Mail Client: MCP over stdio (in-process core, background sync on)\n');
}
