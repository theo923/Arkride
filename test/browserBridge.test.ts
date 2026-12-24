import assert from 'node:assert/strict';
import { on, once } from 'node:events';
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

async function open(code: string, path = '/arkride', headers: Record<string, string> = { origin }) {
  const [port] = code.split(':');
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

async function join(code: string, token = code.split(':')[1]!) {
  const socket = await open(code);
  const { ready, resume } = await reply(socket, { token });
  assert.equal(ready, true);
  assert.match(resume, /^[A-Za-z0-9_-]{43}$/);
  return { socket, resume: resume as string };
}

const connect = async (code: string) => (await join(code)).socket;

async function leave(bridge: BrowserBridge, socket: WebSocket) {
  const left = bridge.connected - 1;
  socket.close();
  while (bridge.connected > left) await settled();
}

async function denied(code: string, message: object) {
  const socket = await open(code);
  const closed = once(socket, 'close');
  socket.send(JSON.stringify(message));
  const [reason] = await closed;
  assert.equal(reason, 1008);
}

test('only the exact extension, loopback host and path can start pairing', async t => {
  const { bridge } = fixture(t);
  const code = (await bridge.pair()).code!;
  await assert.rejects(open(code, '/arkride', {}));
  await assert.rejects(open(code, '/arkride', { origin: `${origin}.example` }));
  await assert.rejects(open(code, '/arkride', { origin, host: 'localhost' }));
  await assert.rejects(open(code, '/arkride?extra'));
  await connect(code);
});

test('no calls or pushes until authenticated; replacing and consuming codes prevents reuse', async t => {
  const { bridge, calls, connections } = fixture(t);
  const old = (await bridge.pair()).code!;
  const code = (await bridge.pair()).code!;
  assert.match(code, /^\d+:[A-Za-z0-9_-]{43}$/);
  await denied(code, { token: old.split(':')[1] });
  await denied(code, { method: 'record', args: ['before'], id: 1 });
  assert.deepEqual(calls, []);
  assert.equal(connections(), 0);
  const socket = await connect(code);
  assert.deepEqual(bridge.status(), { connected: 1 });
  await denied(code, { token: code.split(':')[1] });
  const another = (await bridge.pair()).code!;
  const second = await open(another);
  const pushed = next(socket);
  bridge.push({ type: 'recheck' });
  assert.equal((await reply(second, { token: another.split(':')[1] })).ready, true);
  assert.deepEqual(await pushed, { push: { type: 'recheck' } });
  assert.equal(connections(), 2);
  assert.equal(bridge.connected, 2);
});

test('calls preserve ids, void, results and errors; management and inherited methods stay private', async t => {
  const { bridge, calls } = fixture(t);
  const socket = await connect((await bridge.pair()).code!);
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
  const socket = await connect((await bridge.pair()).code!);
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

test('stop disconnects active and pending tabs, invalidates codes and releases the port', async t => {
  const { bridge } = fixture(t);
  const { socket: first, resume } = await join((await bridge.pair()).code!);
  const code = (await bridge.pair()).code!;
  const pending = await open(code);
  const closed = Promise.all([once(first, 'close'), once(pending, 'close')]);
  bridge.stop();
  await closed;
  assert.deepEqual(bridge.status(), { connected: 0 });
  await assert.rejects(open(code), { code: 'ECONNREFUSED' });
  const fresh = (await bridge.pair()).code!;
  await denied(fresh, { token: resume });
  await connect(fresh);
});

test('a paired panel reconnects with its resume token, also after every panel closed and a code expired', async t => {
  const { bridge } = fixture(t);
  const code = (await bridge.pair()).code!;
  const { socket, resume } = await join(code);
  assert.notEqual(resume, code.split(':')[1]);
  await leave(bridge, socket);
  await denied(code, { token: 'A'.repeat(43) });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  await bridge.pair();
  t.mock.timers.tick(120000);
  t.mock.timers.reset();
  assert.deepEqual(bridge.status(), { connected: 0 });
  for (let round = 0; round < 2; round++) {
    const again = await join(code, resume);
    assert.equal(again.resume, resume);
    await leave(bridge, again.socket);
  }
});

test('an update keeps the pairing: panels are told, and the next build takes their tokens on the same port', async t => {
  const { bridge } = fixture(t);
  assert.equal(bridge.handOver(), undefined);
  const code = (await bridge.pair()).code!;
  const { socket, resume } = await join(code);
  const told = next(socket);
  const handover = bridge.handOver()!;
  assert.deepEqual(await told, { updating: true });
  assert.ok(!JSON.stringify(handover).includes(resume));

  // The old build still holds the port.
  const { bridge: updated } = fixture(t);
  await assert.rejects(updated.restore(handover), { code: 'EADDRINUSE' });
  bridge.stop();
  await updated.restore({ ...handover, expiresAt: Date.now() - 1 });
  await assert.rejects(open(code), { code: 'ECONNREFUSED' });
  await updated.restore(handover);
  await denied(code, { token: handover.resume[0] });
  await denied(code, { token: code.split(':')[1] });
  assert.equal((await join(code, resume)).resume, resume);
  updated.stop();
  assert.equal(updated.handOver(), undefined);
});

test('only the eight newest resume tokens are kept', async t => {
  const { bridge } = fixture(t);
  const tokens: string[] = [];
  let code = '';
  for (let count = 0; count < 9; count++) {
    code = (await bridge.pair()).code!;
    const { socket, resume } = await join(code);
    tokens.push(resume);
    await leave(bridge, socket);
  }
  await denied(code, { token: tokens[0] });
  await join(code, tokens[1]);
});

test('actions go to the panel used last, and only its own well-formed result counts', async t => {
  const { bridge } = fixture(t);
  const { signal } = new AbortController();
  await assert.rejects(bridge.tool({ action: 'list' }, signal), /Open the Arkride side panel/);
  const first = await connect((await bridge.pair()).code!);
  const second = await connect((await bridge.pair()).code!);

  const args = { action: 'read', tabId: 3 } as const;
  const reading = bridge.tool(args, signal);
  const { tool } = await next(second);
  assert.deepEqual(tool.args, args);
  first.send(JSON.stringify({ toolResult: { id: tool.id, content: [{ type: 'text', text: 'forged' }] } }));
  second.send(JSON.stringify({ toolResult: { id: tool.id + 1, content: [] } }));
  // Answered after the forged result was read. It also makes the first panel the one used last.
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
    const { tool } = await next(first);
    first.send(JSON.stringify({ toolResult: { id: tool.id, ...result } }));
    await failed;
  }

  const closed = assert.rejects(bridge.tool(args, signal), /side panel was closed/);
  await next(first);
  first.close();
  await closed;
  const moved = assert.rejects(bridge.tool(args, signal), /side panel was closed/);
  await next(second);
  bridge.stop();
  await moved;
});

test('an aborted action and one unanswered for 60 seconds are cancelled in the panel', async t => {
  const { bridge } = fixture(t);
  const socket = await connect((await bridge.pair()).code!);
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

test('two-minute expiry releases an unused listener without a status request', async t => {
  const { bridge } = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { code, expiresAt } = await bridge.pair();
  assert.equal(expiresAt, 121000);
  t.mock.timers.tick(120000);
  t.mock.timers.reset();
  await assert.rejects(open(code!), { code: 'ECONNREFUSED' });
  assert.deepEqual(bridge.status(), { connected: 0 });
});
