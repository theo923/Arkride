import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { BrowserAccess, Endpoint } from '../src/shared/browser.ts';
import { test, type TestContext } from 'node:test';
import { setImmediate as settled } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { BrowserBridge, dispatch } from '../src/main/browserBridge.ts';

const origin = 'chrome-extension://pofolhlbhhegndbgbpmfeebplbhcepcj';

function fixture(t: TestContext) {
  const calls: string[] = [];
  const handlers = {
    record: (name: string) => {
      calls.push(name);
    },
    count: () => calls.length,
    fail: async () => {
      throw new Error('Session not found');
    },
  };
  let connections = 0;
  const bridge = new BrowserBridge(
    (method, args) => dispatch(handlers, method, args),
    () => connections++,
  );
  t.after(() => bridge.stop());
  return { bridge, calls, connections: () => connections };
}

async function open({ port }: Endpoint, path = '/arkride', headers: Record<string, string> = { origin }) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  await once(socket, 'open');
  return socket;
}

async function next(socket: WebSocket) {
  const [data] = await once(socket, 'message');
  return JSON.parse(data.toString());
}

async function reply(socket: WebSocket, message: object) {
  const received = next(socket);
  socket.send(JSON.stringify(message));
  return received;
}

async function discover(endpoint: Endpoint) {
  const socket = await open(endpoint);
  assert.deepEqual(await reply(socket, { token: endpoint.token }), { proof: endpoint.proof });
  return socket;
}

async function join(endpoint: Endpoint, secret: string) {
  const socket = await discover(endpoint);
  assert.deepEqual(await reply(socket, { secret, browser: 'Chrome' }), { ready: true });
  return socket;
}

async function approve(bridge: BrowserBridge, endpoint: Endpoint, secret = randomUUID()) {
  const socket = await discover(endpoint);
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ secret, browser: 'Chrome' }));
  assert.equal((await closed)[0], 1008);
  const { id } = bridge.status().requests[0]!;
  bridge.manage('approve', id);
  return { socket: await join(endpoint, secret), id, secret };
}

async function leave(bridge: BrowserBridge, socket: WebSocket) {
  const left = bridge.connected - 1;
  socket.close();
  while (bridge.connected > left) await settled();
}

async function denied(code: Endpoint, message: object) {
  const socket = await open(code);
  const closed = once(socket, 'close');
  socket.send(JSON.stringify(message));
  const [reason] = await closed;
  assert.equal(reason, 1008);
}

test('only the exact extension, loopback host and path can start discovery', async t => {
  const { bridge } = fixture(t);
  const endpoint = await bridge.start({ profiles: [] });
  await assert.rejects(open(endpoint, '/arkride', {}));
  await assert.rejects(open(endpoint, '/arkride', { origin: `${origin}.example` }));
  await assert.rejects(open(endpoint, '/arkride', { origin, host: 'localhost' }));
  await assert.rejects(open(endpoint, '/arkride?extra'));
  await approve(bridge, endpoint);
});

test('discovery alone cannot call or subscribe; approval requests expire', async t => {
  const { bridge, calls, connections } = fixture(t);
  const endpoint = await bridge.start({ profiles: [] });
  await denied(endpoint, { token: 'a'.repeat(43) });
  await denied(endpoint, { method: 'record', args: ['before'], id: 1 });
  const pending = await discover(endpoint);
  bridge.push({ type: 'recheck' });
  const closed = once(pending, 'close');
  pending.send(JSON.stringify({ secret: randomUUID(), browser: 'Chrome' }));
  assert.equal((await closed)[0], 1008);
  assert.equal(connections(), 0);
  assert.deepEqual(calls, []);
  const { id } = bridge.status().requests[0]!;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(90000);
  assert.throws(() => bridge.manage('approve', id), /expired/);
  assert.deepEqual(bridge.status().requests, []);
  t.mock.timers.reset();
  const { socket } = await approve(bridge, endpoint);
  bridge.push({ type: 'recheck' });
  assert.deepEqual(await reply(socket, { id: 1, method: 'count', args: [] }), { id: 1, result: 0 });
  socket.send(JSON.stringify({ subscribed: true }));
  await reply(socket, { id: 2, method: 'count', args: [] });
  const pushed = next(socket);
  bridge.push({ type: 'recheck' });
  assert.deepEqual(await pushed, { push: { type: 'recheck' } });
  assert.equal(connections(), 1);
});

test('calls preserve ids, void, results and errors; management and inherited methods stay private', async t => {
  const { bridge, calls } = fixture(t);
  const { socket } = await approve(bridge, await bridge.start({ profiles: [] }));
  assert.deepEqual(await reply(socket, { id: 1, method: 'record', args: ['hello'] }), { id: 1 });
  assert.deepEqual(calls, ['hello']);
  assert.deepEqual(await reply(socket, { id: 2, method: 'count', args: [] }), { id: 2, result: 1 });
  assert.deepEqual(await reply(socket, { id: 3, method: 'fail', args: [] }), { id: 3, error: 'Session not found' });
  for (const method of ['browserAccess', 'constructor', 'toString', '__proto__']) {
    assert.deepEqual(await reply(socket, { id: 4, method, args: [] }), { id: 4, error: 'Unknown method' });
  }
  const closed = once(socket, 'close');
  socket.send('not json');
  assert.equal((await closed)[0], 1008);
});

test('excess concurrent calls fail individually and the tab can keep working', { timeout: 5000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const bridge = new BrowserBridge(
    method => (method === 'hold' ? gate.promise : 'available'),
    () => {},
  );
  t.after(() => bridge.stop());
  const { socket } = await approve(bridge, await bridge.start({ profiles: [] }));
  for (let id = 1; id <= 64; id++) socket.send(JSON.stringify({ id, method: 'hold', args: [] }));
  const rejected = await reply(socket, { id: 65, method: 'read', args: [] });
  assert.equal(rejected.id, 65);
  assert.match(rejected.error, /Too many requests/);
  // An action's result is not a request.
  const acting = bridge.tool({ action: 'list' }, new AbortController().signal);
  const { tool } = await next(socket);
  socket.send(JSON.stringify({ toolResult: { id: tool.id, content: [] } }));
  assert.deepEqual(await acting, []);
  const replies = on(socket, 'message');
  gate.resolve();
  const received = new Set<number>();
  for await (const [data] of replies) {
    received.add(JSON.parse(data.toString()).id);
    if (received.size === 64) break;
  }
  assert.deepEqual(await reply(socket, { id: 66, method: 'read', args: [] }), { id: 66, result: 'available' });
});

test('restart rotates discovery credentials, remembers only approved hashes and respects revocation', async t => {
  const { bridge } = fixture(t);
  const saved: BrowserAccess = { profiles: [] };
  const endpoint = await bridge.start(saved);
  const { socket, secret, id } = await approve(bridge, endpoint);
  assert.ok(!JSON.stringify(saved).includes(secret));
  const pending = await open(endpoint);
  const closed = Promise.all([once(socket, 'close'), once(pending, 'close')]);
  bridge.stop();
  await closed;
  await assert.rejects(open(endpoint), { code: 'ECONNREFUSED' });
  const updated = fixture(t).bridge;
  const fresh = await updated.start(structuredClone(saved));
  await denied(fresh, { token: endpoint.token });
  const again = await join(fresh, secret);
  await leave(updated, again);
  const resumed = await join(fresh, secret);
  const revoked = once(resumed, 'close');
  updated.manage('revoke', id);
  await revoked;
  assert.deepEqual(updated.status().profiles, []);
  const retry = await discover(fresh);
  const refused = once(retry, 'close');
  retry.send(JSON.stringify({ secret, browser: 'Chrome' }));
  assert.equal((await refused)[0], 1008);
  assert.equal(updated.connected, 0);
});

test('profile selection survives unrelated calls, attached tabs route to the owner and never fall back', async t => {
  const { bridge } = fixture(t);
  const { signal } = new AbortController();
  await assert.rejects(bridge.tool({ action: 'list' }, signal), /select a browser/);
  const endpoint = await bridge.start({ profiles: [] });
  const a = await approve(bridge, endpoint);
  const b = await approve(bridge, endpoint);
  const first = a.socket,
    second = b.socket;
  const tab = { id: 3, current: true, title: 'Other profile', url: 'https://example.org/' };
  second.send(JSON.stringify({ tabs: [tab], control: true }));
  await reply(second, { id: 1, method: 'count', args: [] });
  assert.deepEqual(bridge.state().tabs, []);
  const listing = bridge.tool({ action: 'list' }, signal);
  const list = await next(first);
  first.send(JSON.stringify({ toolResult: { id: list.tool.id, content: [] } }));
  await listing;
  bridge.manage('select', b.id);
  assert.deepEqual(bridge.state().tabs, [tab]);
  assert.throws(() => bridge.manage('on', a.id), /changed/);
  const control = next(second);
  bridge.manage('off', b.id);
  assert.deepEqual(await control, { control: false });
  bridge.manage('select', a.id);
  const args = { action: 'read', tabId: 3 } as const;
  const reading = bridge.tool(args, signal);
  const { tool } = await next(second);
  assert.deepEqual(tool.args, args);
  first.send(JSON.stringify({ toolResult: { id: tool.id, content: [{ type: 'text', text: 'forged' }] } }));
  second.send(JSON.stringify({ toolResult: { id: tool.id + 1, content: [] } }));
  await reply(first, { id: 1, method: 'count', args: [] });
  const content = [
    { type: 'text', text: 'page' },
    { type: 'image', data: 'aGk=', mimeType: 'image/png' },
  ];
  second.send(JSON.stringify({ toolResult: { id: tool.id, content } }));
  assert.deepEqual(await reading, content);

  for (const [result, message] of [
    [{ error: 'No such tab' }, /No such tab/],
    [{ content: [{ type: 'text' }] }, /invalid result/],
  ] as const) {
    const failed = assert.rejects(bridge.tool(args, signal), message);
    const { tool } = await next(second);
    second.send(JSON.stringify({ toolResult: { id: tool.id, ...result } }));
    await failed;
  }

  const closed = assert.rejects(bridge.tool(args, signal), /disconnected/);
  await next(second);
  second.close();
  await closed;
  await assert.rejects(bridge.tool(args, signal), /no longer available/);
  const moved = assert.rejects(bridge.tool({ action: 'list' }, signal), /disconnected/);
  await next(first);
  bridge.stop();
  await moved;
});

test('an aborted action and one unanswered for 60 seconds are cancelled in the panel', async t => {
  const { bridge } = fixture(t);
  const { socket } = await approve(bridge, await bridge.start({ profiles: [] }));
  const controller = new AbortController();
  const aborted = assert.rejects(bridge.tool({ action: 'list' }, controller.signal), /cancelled/);
  const first = (await next(socket)).tool;
  let cancel = next(socket);
  controller.abort();
  await aborted;
  assert.deepEqual(await cancel, { toolCancel: first.id });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = assert.rejects(bridge.tool({ action: 'list' }, new AbortController().signal), /60 seconds/);
  const second = (await next(socket)).tool;
  cancel = next(socket);
  t.mock.timers.tick(60000);
  t.mock.timers.reset();
  await late;
  assert.deepEqual(await cancel, { toolCancel: second.id });
});

test('a replacement worker takes over exactly once without losing its connection to the old close event', async t => {
  const { bridge } = fixture(t);
  const endpoint = await bridge.start({ profiles: [] });
  const { socket, secret } = await approve(bridge, endpoint);
  const closed = once(socket, 'close');
  const fresh = await join(endpoint, secret);
  await closed;
  assert.deepEqual(await reply(fresh, { id: 1, method: 'count', args: [] }), { id: 1, result: 0 });
  assert.equal(bridge.status().online.length, 1);
});
