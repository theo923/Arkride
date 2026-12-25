import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { BrowserBridge } from '../src/main/browserBridge.ts';
import { projectFolder, webCipher } from '../src/main/web.ts';
import { Store } from '../src/main/store.ts';

function temporary(t: TestContext) {
  // native expands Windows short names (RUNNER~1), as the app's realpath does
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'arkride-web-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the NAS picker accepts nested folders but not files, traversal or links outside the share', async t => {
  const folder = temporary(t);
  const root = join(folder, 'projects');
  const site = join(root, 'team', 'site');
  mkdirSync(site, { recursive: true });
  writeFileSync(join(root, 'notes'), 'notes');
  symlinkSync(folder, join(root, 'outside'), 'junction');
  assert.equal(await projectFolder(root, 'team/site'), site);
  assert.equal(await projectFolder(root, site), site);
  for (const name of ['', '..', 'notes', 'outside', folder, 'missing']) await assert.rejects(projectFolder(root, name));
});

test('the NAS can reopen a saved assistant key across restarts but not with a different data key', async t => {
  const data = temporary(t);
  const store = new Store(data, webCipher(data));
  await store.setWebuiKey('example key');
  store.save();
  const restored = new Store(data, webCipher(data));
  await restored.readWebuiKey();
  assert.equal(restored.webuiKey, 'example key');
  const moved = new Store(data, webCipher(temporary(t)));
  await moved.readWebuiKey();
  assert.equal(moved.webuiKey, '');
  assert.equal(moved.webuiKeyUnreadable, true);
});

test('only a signed-in web tab can call the workspace, and it can reconnect', async t => {
  const calls: string[] = [];
  const bridge = new BrowserBridge(
    method => calls.push(method),
    () => {},
  );
  const server = createServer();
  server.on('upgrade', (req, socket, head) => bridge.acceptWeb(req, socket, head, token => (token === 'current' ? Date.now() + 60000 : 0)));
  server.listen(0, '127.0.0.1');
  t.after(() => {
    bridge.stop();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `ws://127.0.0.1:${address.port}/arkride`;
  for (const input of [{ token: 'expired' }, { id: 1, method: 'snapshot', args: [] }]) {
    const socket = new WebSocket(url);
    await once(socket, 'open');
    socket.send(JSON.stringify(input));
    assert.equal((await once(socket, 'close'))[0], 1008);
  }
  assert.deepEqual(calls, []);
  for (const expected of [1, 2]) {
    const socket = new WebSocket(url);
    await once(socket, 'open');
    socket.send(JSON.stringify({ token: 'current' }));
    assert.equal(JSON.parse((await once(socket, 'message'))[0]).ready, true);
    socket.send(JSON.stringify({ id: 1, method: 'snapshot', args: [] }));
    assert.deepEqual(JSON.parse((await once(socket, 'message'))[0]), { id: 1, result: expected });
    socket.close();
    await once(socket, 'close');
  }
});
