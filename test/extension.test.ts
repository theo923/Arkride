import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { WebSocketServer } from 'ws';
import { checkRequestSize, connect, parseCode, RejectedError, returned, type Tools } from '../src/extension/bridge.ts';
import type { Push } from '../src/shared/types.ts';

const token = Buffer.alloc(32, 251).toString('base64url');
const resume = Buffer.alloc(32, 7).toString('base64url');
const noTools: Tools = { run: () => assert.fail('no tool was sent'), cancel() {}, stop() {} };

test('pairing accepts only a decimal TCP port and 43 base64url characters', () => {
  for (const port of [1, 65535]) assert.deepEqual(parseCode(`${port}:${token}`), { port, token });
  for (const port of ['', '0', '01', '-1', '65536', '1.1', 'localhost:80', ' 80', '8e2']) {
    assert.throws(() => parseCode(`${port}:${token}`), /complete pairing code/);
  }
  for (const bad of ['', token.slice(1), token + 'a', token + '=', '/' + token.slice(1), token + '\n']) {
    assert.throws(() => parseCode(`8010:${bad}`), /complete pairing code/);
  }
});

test('requests fit through the exact UTF-8 byte limit, including surrogate pairs', () => {
  for (const text of ['ascii', 'é', '中', '𐐀', 'aé中𐐀']) {
    const bytes = Buffer.byteLength(text);
    checkRequestSize(text, bytes);
    assert.throws(() => checkRequestSize(text, bytes - 1), /Remove attachments/);
  }
});

async function listen(t: TestContext) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/arkride' });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { server, desktop: { port: address.port, token } };
}

test('a refused code does not open a workspace', { timeout: 5000 }, async t => {
  const { server, desktop } = await listen(t);
  server.on('connection', socket => socket.once('message', () => socket.close(1008)));
  await assert.rejects(
    connect(desktop, noTools, () => assert.fail('never paired')),
    RejectedError,
  );
});

test('an unreachable desktop is not a refusal, so the saved pairing is kept', { timeout: 5000 }, async t => {
  const { server, desktop } = await listen(t);
  await new Promise(resolve => server.close(resolve));
  await assert.rejects(
    connect(desktop, noTools, () => assert.fail('never paired')),
    (error: Error) => !(error instanceof RejectedError) && /Cannot reach/.test(error.message),
  );
});

test('a panel knows an update from a lost connection, and sees the desktop return', { timeout: 5000 }, async t => {
  const { server, desktop } = await listen(t);
  let updating = true;
  server.on('connection', socket => {
    socket.once('message', () => {
      socket.send(JSON.stringify({ ready: true, resume }));
      if (updating) socket.send(JSON.stringify({ updating }));
      socket.close();
    });
  });
  for (const expected of [true, false]) {
    updating = expected;
    const left = Promise.withResolvers<boolean>();
    await connect(desktop, noTools, left.resolve);
    assert.equal(await left.promise, expected);
  }
  assert.equal(await returned(desktop.port), true);
});

test('tools answer with content or an error, cancels reach them and a lost connection stops them', { timeout: 5000 }, async t => {
  const { server, desktop } = await listen(t);
  const results: unknown[] = [];
  server.on('connection', socket => {
    socket.once('message', () => {
      socket.on('message', data => {
        results.push(JSON.parse(data.toString()));
        if (results.length === 2) socket.close();
      });
      for (const message of [{ ready: true, resume }, { tool: { id: 1, args: { action: 'list' } } }, { tool: { id: 2, args: { action: 'read' } } }, { toolCancel: 2 }])
        socket.send(JSON.stringify(message));
    });
  });
  const cancelled = Promise.withResolvers<never>();
  const stopped = Promise.withResolvers<void>();
  const tools: Tools = {
    run: async id => (id === 1 ? [{ type: 'text', text: 'tabs' }] : cancelled.promise),
    cancel: id => cancelled.reject(new Error(`cancelled ${id}`)),
    stop: stopped.resolve,
  };
  assert.equal((await connect(desktop, tools, () => {})).resume, resume);
  await stopped.promise;
  assert.deepEqual(results, [{ toolResult: { id: 1, content: [{ type: 'text', text: 'tabs' }] } }, { toolResult: { id: 2, error: 'cancelled 2' } }]);
});

test('correlates concurrent calls across pushes and rejects pending and stale calls on disconnect', { timeout: 5000 }, async t => {
  const { server, desktop } = await listen(t);
  const requests: { id: number; method: string; args: unknown[] }[] = [];
  server.on('connection', socket => {
    socket.once('message', data => {
      assert.deepEqual(JSON.parse(data.toString()), { token });
      socket.on('message', data => {
        requests.push(JSON.parse(data.toString()));
        if (requests.length === 2) {
          socket.send(JSON.stringify({ id: requests[1].id, result: [] }));
          socket.send(JSON.stringify({ push: { type: 'recheck' } }));
          socket.send(JSON.stringify({ id: requests[0].id, error: 'Unknown project' }));
        } else if (requests.length === 4) socket.close();
      });
      socket.send(JSON.stringify({ ready: true, resume }));
    });
  });
  const pushes: Push[] = [];
  let disconnected = false;
  const { bridge } = await connect(desktop, noTools, () => {
    disconnected = true;
  });
  bridge.onPush(push => pushes.push(push));
  const failed = assert.rejects(bridge.call('commands', 'missing'), /Unknown project/);
  assert.deepEqual(await bridge.call('commands', 'project'), []);
  await failed;
  assert.deepEqual(
    requests.map(({ method, args }) => [method, args]),
    [
      ['commands', ['missing']],
      ['commands', ['project']],
    ],
  );
  assert.deepEqual(pushes, [{ type: 'recheck' }]);
  await Promise.all([assert.rejects(bridge.call('snapshot'), /Disconnected/), assert.rejects(bridge.call('quota'), /Disconnected/)]);
  assert.equal(disconnected, true);
  await assert.rejects(bridge.call('snapshot'), /Disconnected/);
});
