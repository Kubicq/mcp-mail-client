/** In-app chat: parsing Claude Code's stream-json output (lines taken from a real run, trimmed). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeLine, type ChatEvent, type ClaudeStreamState } from '../desktop/chat.js';

const run = (lines: object[]) => {
  const st: ClaudeStreamState = { wroteText: false, done: false };
  const events: ChatEvent[] = [];
  for (const l of lines) events.push(...parseClaudeLine(JSON.stringify(l), st, 'c1'));
  return { st, events };
};

const sid = '232c7c1f-81dc-4ed1-85c6-262952d1d317';
const delta = (text: string) => ({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } } });
const start = (block: object) => ({ type: 'stream_event', session_id: sid, event: { type: 'content_block_start', index: 0, content_block: block } });

test('tool call, streamed text and result become chat events; the session id is kept', () => {
  const { st, events } = run([
    { type: 'system', subtype: 'init', session_id: sid, tools: [], mcp_servers: [{ name: 'mail', status: 'connected', source: 'dynamic' }] },
    start({ type: 'tool_use', id: 'toolu_1', name: 'mcp__mail__list_accounts', input: {} }),
    { type: 'user', session_id: sid, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [] }] } },
    start({ type: 'thinking', thinking: '' }),
    start({ type: 'text', text: '' }),
    delta('Máte jeden '),
    delta('účet.'),
    { type: 'result', subtype: 'success', is_error: false, session_id: sid, result: 'Máte jeden účet.', total_cost_usd: 0.11 },
  ]);
  assert.deepEqual(events, [
    { chatId: 'c1', kind: 'tool', tool: 'list_accounts' },
    { chatId: 'c1', kind: 'text', text: 'Máte jeden ' },
    { chatId: 'c1', kind: 'text', text: 'účet.' },
    { chatId: 'c1', kind: 'done', costUsd: 0.11 },
  ]);
  assert.equal(st.sessionId, sid);
  assert.equal(st.done, true);
});

test('a second text block (after a tool call) starts a new paragraph', () => {
  const { events } = run([start({ type: 'text', text: '' }), delta('Hledám.'), start({ type: 'tool_use', name: 'mcp__mail__search_messages' }), start({ type: 'text', text: '' }), delta('Hotovo.')]);
  assert.deepEqual(
    events.map((e) => (e.kind === 'text' ? e.text : e.kind)),
    ['Hledám.', 'tool', '\n\n', 'Hotovo.'],
  );
});

test('a mail MCP server that failed to start and an error result are reported', () => {
  const { events } = run([
    { type: 'system', subtype: 'init', session_id: sid, mcp_servers: [{ name: 'mail', status: 'failed' }] },
    { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sid },
  ]);
  assert.equal(events.length, 2);
  assert.ok(events.every((e) => e.kind === 'error'));
  assert.match((events[0] as { message: string }).message, /failed/);
});

test('garbage and unrelated lines are ignored', () => {
  const st: ClaudeStreamState = { wroteText: false, done: false };
  assert.deepEqual(parseClaudeLine('not json', st, 'c1'), []);
  assert.deepEqual(parseClaudeLine(JSON.stringify({ type: 'rate_limit_event' }), st, 'c1'), []);
});
