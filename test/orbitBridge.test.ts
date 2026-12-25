import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { OrbitBridge, type OrbitHost, type OrbitSession } from '../src/main/orbitBridge.ts';
import type { AgentMeta, Item, SessionState, UiRequest } from '../src/shared/types.ts';

const ID = '7d0c2f34-1111-4a5b-8c6d-000000000001';
const idle: AgentMeta = { id: 'main', kind: 'main', role: '', task: '', model: 'demo/large', status: 'idle', activity: '', tokens: 0, cost: 0, contextPercent: 25, contextWindow: 1000 };
const quiet: SessionState = { todos: [], requests: [], queued: [], removed: [], git: null };

async function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'arkride-orbit-'));
  const calls: unknown[][] = [];
  const session: OrbitSession = { id: ID, title: 'Fix search', project: 'demo', cwd: 'C:\\demo', model: 'demo/large', busy: false, needsInput: false };
  const list = [session];
  const view = { meta: idle, items: [] as Item[], state: quiet };
  const host: OrbitHost = {
    workspace: () => assert.fail('Not for these routes'),
    call: () => assert.fail('Not for these routes'),
    sessions: () => list,
    snapshot: async id => ({ id, ...view.state, agents: [{ meta: view.meta, items: view.items }] }),
    prompt: async (...args) => {
      if (args[1] === 'refuse') throw new Error('Merging files');
      calls.push(['prompt', ...args]);
    },
    abort: async id => calls.push(['abort', id]),
    answer: (...args) => calls.push(['answer', ...args]),
    models: async () => [
      { id: 'demo/large', name: 'Large', provider: 'demo', thinking: [] },
      { id: 'demo/small', name: 'Small', provider: 'demo', thinking: [] },
    ],
    setModel: async (_id, model) => void (session.model = model),
    skills: async () => [{ name: 'tidy', description: 'Tidies' }],
  };
  const bridge = new OrbitBridge(folder, host);
  t.after(() => {
    bridge.stop();
    rmSync(folder, { recursive: true, force: true });
  });
  await bridge.start();
  const file = join(folder, 'orbit.json');
  const { port, token } = JSON.parse(readFileSync(file, 'utf8')) as { port: number; token: string };
  const post = (path: string, body: object = {}, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
  const ask = async (body: object) => (await post('/ask', { id: ID, ...body })).json();
  return { bridge, calls, session, list, view, file, port, post, ask };
}

/** Any frame or answer, with what the tests read of it. */
interface Frame {
  t?: string;
  version?: number;
  hosts?: unknown[];
  url?: string;
  access?: string;
  state?: { isStreaming: boolean };
  readOnly?: boolean;
  entryCount?: number;
  final?: boolean;
  entries?: Entry[];
  entry?: Entry;
  event?: { type: string; message?: { content: string } };
  request?: { reqId: number; kind: string };
}
interface Entry {
  id: string;
  customType?: string;
  message?: { role: string; content: string; usage?: { totalTokens: number } };
}

/** What Orbit does with a link. */
async function enter(url: string, { hello = true, headers = {} } = {}) {
  const [, port, room, secret] = /^http:\/\/127\.0\.0\.1:(\d+)\/r\/([\w-]{22})\.([\w-]+)$/.exec(url)!;
  const data = Buffer.from(secret!, 'base64url');
  const key = data.subarray(0, 32);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/r/${room}?role=guest`, { headers });
  const frames: Frame[] = [];
  let arrived = Promise.withResolvers<void>();
  socket.on('message', (raw: Buffer) => {
    const open = createDecipheriv('aes-256-gcm', key, raw.subarray(4, 16));
    open.setAuthTag(raw.subarray(-16));
    frames.push(JSON.parse(Buffer.concat([open.update(raw.subarray(16, -16)), open.final()]).toString()));
    arrived.resolve();
    arrived = Promise.withResolvers();
  });
  const next = async (): Promise<Frame> => {
    while (!frames.length) await arrived.promise;
    return frames.shift()!;
  };
  const send = (frame: object) => {
    const iv = randomBytes(12);
    const seal = createCipheriv('aes-256-gcm', key, iv);
    socket.send(Buffer.concat([Buffer.alloc(4), iv, seal.update(JSON.stringify(frame)), seal.final(), seal.getAuthTag()]));
  };
  await once(socket, 'open');
  if (hello) send({ t: 'hello', proto: 3, name: 'test', writeToken: data.length === 48 ? data.subarray(32).toString('base64url') : undefined });
  return { socket, next, send, data };
}

test('lists sessions and gives each a link that stays the same, as omp collab does', async t => {
  const { post, session } = await fixture(t);
  session.ompId = 'omp-1';
  const listed = (await (await post('/list')).json()) as Frame;
  assert.equal(listed.version, 1);
  assert.deepEqual(listed.hosts, [
    {
      instanceId: ID,
      generation: 1,
      pid: process.pid,
      sessionId: ID,
      ompSessionId: 'omp-1',
      sessionName: 'Fix search',
      project: 'demo',
      cwd: 'C:\\demo',
      model: 'demo/large',
      busy: false,
      inputRequired: false,
      relayConnected: true,
      access: 'control',
    },
  ]);
  const link = async (view: boolean) => (await (await post('/link', { id: ID, view })).json()) as Frame;
  const control = await link(false);
  assert.equal(control.access, 'control');
  assert.deepEqual(await link(false), control);
  const view = await link(true);
  assert.equal(view.access, 'view');
  assert.notEqual(view.url, control.url);
  assert.equal((await post('/link', { id: 'other' })).status, 404);
});

test('refuses a wrong token, web pages, other hosts, unknown rooms and other keys', async t => {
  const { post, port } = await fixture(t);
  assert.equal((await post('/list', {}, { authorization: 'Bearer nope' })).status, 404);
  assert.equal((await post('/list', {}, { authorization: '' })).status, 404);
  assert.equal((await post('/list', {}, { origin: 'https://example.test' })).status, 404);
  assert.equal((await post('/link', { id: ID, pad: 'x'.repeat(70_000) })).status, 400);
  const { url } = (await (await post('/link', { id: ID })).json()) as { url: string };
  await assert.rejects(enter(url, { headers: { origin: 'https://example.test' } }));
  await assert.rejects(enter(url, { headers: { host: `localhost:${port}` } }));
  await assert.rejects(enter(url.replace(/r\/[\w-]{22}/, `r/${'a'.repeat(22)}`)));
  const [address] = url.split('.').slice(-1);
  const guest = await enter(url.replace(address!, randomBytes(48).toString('base64url')));
  assert.equal((await once(guest.socket, 'close'))[0], 1008);
});

test('a guest gets the settled transcript, then what streams, each entry once', async t => {
  const { bridge, view, post } = await fixture(t);
  view.items = [
    { kind: 'user', text: 'Hello', from: 'you', images: ['x'] },
    { kind: 'thinking', text: 'hidden' },
    { kind: 'tool', callId: '1', name: 'bash', args: {}, status: 'done', output: 'ok', intent: 'Testing' },
    { kind: 'text', text: 'Done', usage: { ms: 1, tokens: 70, cost: 0.5 } },
  ];
  view.state = { ...quiet, todos: [{ name: 'Plan', tasks: [{ content: 'Ship', status: 'pending' }] }] };
  const { url } = (await (await post('/link', { id: ID })).json()) as { url: string };
  const { next } = await enter(url);
  const welcome = await next();
  assert.deepEqual({ ...welcome, state: undefined }, { t: 'welcome', proto: 3, header: { id: ID }, state: undefined, entryCount: 4, readOnly: false });
  assert.deepEqual(welcome.state, { isStreaming: false, queuedMessageCount: 0, model: { provider: 'demo', id: 'large' }, contextUsage: { tokens: 250, contextWindow: 1000 } });
  const { entries, final } = await next();
  assert.equal(final, true);
  assert.deepEqual(
    entries!.map(entry => entry.message?.role ?? entry.customType),
    ['user', 'toolResult', 'assistant', 'user_todo_edit'],
  );
  assert.equal(entries![1]!.message!.content, 'Testing\nok');
  assert.deepEqual(entries![2]!.message!.usage, { totalTokens: 70, cost: { total: 0.5 } });

  const { state } = view;
  bridge.push(ID, state, { meta: { ...idle, status: 'running' }, length: 5, items: [[4, { kind: 'text', text: 'Str', live: true }]] });
  assert.equal((await next()).event!.message!.content, 'Str');
  assert.equal((await next()).event!.type, 'agent_start');
  assert.equal((await next()).state!.isStreaming, true);
  bridge.push(ID, state, { length: 5, items: [[4, { kind: 'text', text: 'Stream' }]] });
  const settled = (await next()).entry!;
  assert.equal(settled.message!.content, 'Stream');
  // Again unchanged: nothing. With its usage: the same entry, for the figures.
  bridge.push(ID, state, { length: 5, items: [[4, { kind: 'text', text: 'Stream' }]] });
  bridge.push(ID, state, { length: 5, items: [[4, { kind: 'text', text: 'Stream', usage: { ms: 1, tokens: 9, cost: 0 } }]] });
  const counted = (await next()).entry!;
  assert.equal(counted.id, settled.id);
  assert.equal(counted.message!.usage!.totalTokens, 9);

  // `/clear`
  view.items = [];
  view.state = quiet;
  bridge.push(ID, quiet, { length: 0, items: [] });
  const again = await next();
  assert.equal(again.t, 'welcome');
  assert.equal(again.entryCount, 0);
});

test('a control guest prompts, queues, stops and answers; a view guest only watches', async t => {
  const { bridge, calls, post, view } = await fixture(t);
  const requests: UiRequest[] = [
    { id: 'q1', method: 'select', title: 'Which?', options: ['A', 'B'], approval: true },
    { id: 'q2', method: 'confirm', title: 'Sure?' },
    { id: 'q3', method: 'input', title: 'Password', secret: true },
  ];
  view.state = { ...quiet, requests };
  const link = async (viewOnly: boolean) => ((await (await post('/link', { id: ID, view: viewOnly })).json()) as { url: string }).url;
  const guest = await enter(await link(false));
  await guest.next();
  const asked = [(await guest.next()).request!, (await guest.next()).request!, (await guest.next()).request!];
  assert.deepEqual(
    asked.map(({ reqId, kind }) => [reqId, kind]),
    [
      [1, 'select'],
      [2, 'select'],
      [3, 'input'],
    ],
  );
  guest.send({ t: 'ui-response', reqId: 1, value: 'C' });
  assert.equal((await guest.next()).t, 'error');
  guest.send({ t: 'ui-response', reqId: 3, value: 'secret' });
  assert.equal((await guest.next()).t, 'error');
  guest.send({ t: 'ui-response', reqId: 1, value: 'B' });
  guest.send({ t: 'ui-response', reqId: 2, value: 'No' });
  guest.send({ t: 'prompt', text: 'Go' });
  guest.send({ t: 'prompt', text: 'Then', followUp: true });
  guest.send({ t: 'abort' });
  guest.send({ t: 'prompt', text: 'refuse' });
  assert.deepEqual(await guest.next(), { t: 'error', message: 'Merging files' });
  const made = [
    ['answer', ID, 'q1', { value: 'B' }],
    ['answer', ID, 'q2', { confirmed: false }],
    ['prompt', ID, 'Go', false],
    ['prompt', ID, 'Then', true],
    ['abort', ID],
  ];
  assert.deepEqual(calls, made);
  bridge.push(ID, { ...quiet, requests: requests.slice(1) }, undefined);
  assert.deepEqual(await guest.next(), { t: 'ui-request-end', reqId: 1 });

  const watcher = await enter(await link(true));
  assert.equal((await watcher.next()).readOnly, true);
  watcher.send({ t: 'prompt', text: 'No' });
  // The first frame after the welcome: it was not asked the questions either.
  assert.deepEqual(await watcher.next(), { t: 'error', message: 'This link is view-only' });
  assert.deepEqual(calls, made);
});

test('answers for the model, skills and to-dos, and switches the model only as it was seen and when idle', async t => {
  const { ask, session } = await fixture(t);
  assert.deepEqual(await ask({ op: 'list' }), {
    ok: true,
    current: { provider: 'demo', id: 'large' },
    models: [
      { provider: 'demo', id: 'large', name: 'Large' },
      { provider: 'demo', id: 'small', name: 'Small' },
    ],
  });
  const set = { op: 'set', expected: 'demo/large', selector: 'demo/small' };
  assert.deepEqual(await ask({ ...set, expected: 'demo/other' }), { ok: false });
  assert.deepEqual(await ask({ ...set, selector: 'demo/none' }), { ok: false });
  session.busy = true;
  assert.deepEqual(await ask(set), { ok: false });
  session.busy = false;
  assert.deepEqual(await ask(set), { ok: true, current: { provider: 'demo', id: 'small' } });
  assert.deepEqual(await ask({ op: 'skills' }), { ok: true, skills: [{ name: 'tidy', description: 'Tidies' }] });
  assert.deepEqual(await ask({ op: 'todo' }), { ok: true, phases: [] });
  assert.deepEqual(await ask({ op: 'goal' }), { ok: false, reason: 'unsupported' });
});

test('a removed session and turning it off both send guests away, and a new start has a new token', async t => {
  const { bridge, list, file, post, session } = await fixture(t);
  const { url } = (await (await post('/link', { id: ID })).json()) as { url: string };
  const first = await enter(url);
  await first.next();
  list.length = 0;
  bridge.refresh();
  assert.equal((await first.next()).t, 'bye');
  list.push(session);
  const second = await enter(url);
  await second.next();
  const before = JSON.parse(readFileSync(file, 'utf8')) as { token: string };
  bridge.stop();
  assert.equal((await second.next()).t, 'bye');
  assert.equal(existsSync(file), false);
  await assert.rejects(post('/list'));
  await bridge.start();
  assert.notEqual((JSON.parse(readFileSync(file, 'utf8')) as { token: string }).token, before.token);
});
