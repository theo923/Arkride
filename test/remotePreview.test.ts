import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { BrowserBridge } from '../src/main/browserBridge.ts';
import { origin } from '../src/main/nativeBrowser.ts';
import { remotePreview } from '../src/shared/remotePreview.ts';

function fixture() {
  const started: string[][] = [];
  let cwd = 'local/isolated';
  const question = Promise.withResolvers<string>();
  const answer = Promise.withResolvers<boolean>();
  const request = remotePreview({
    cwd: () => cwd,
    async confirm(message, detail) {
      question.resolve(message + '\n' + detail);
      return answer.promise;
    },
    async start(id, command) {
      started.push([id, command]);
      return { command, cwd, url: 'http://127.0.0.1:54321/', running: true, state: 'Starting', log: '' };
    },
  });
  return {
    request,
    started,
    question: question.promise,
    answer: answer.resolve,
    move: () => {
      cwd = 'local/shared';
    },
  };
}

test('Orbit cannot send command text, and desktop consent covers only the displayed fixed script', async () => {
  const { request, started, question, answer } = fixture();
  const orbit = () => 'Orbit';
  await assert.rejects(request(['s1', 'npm run other'], orbit), /cannot be customized/);
  await assert.rejects(request(['s1']), /access/);
  const pending = request(['s1'], orbit);
  assert.match(await question, /Orbit[\s\S]*local\/isolated[\s\S]*npm run dev -- --host \{host\} --port \{port\}[\s\S]*paired devices/);
  assert.deepEqual(started, []);
  await assert.rejects(request(['s2'], orbit), /awaiting/);
  answer(true);
  assert.equal((await pending).state, 'Starting');
  assert.deepEqual(started, [['s1', 'npm run dev -- --host {host} --port {port}']]);
});

test('declining, disabling Orbit or changing the workspace cancels the request', async () => {
  for (const reason of ['decline', 'disable', 'move']) {
    const { request, started, question, answer, move } = fixture();
    let enabled = true;
    const pending = request(['s1'], () => (enabled ? 'Orbit' : undefined));
    await question;
    if (reason === 'move') move();
    if (reason === 'disable') enabled = false;
    answer(reason !== 'decline');
    await assert.rejects(pending, /declined|changed/);
    assert.deepEqual(started, []);
  }
});

test('revoking the requesting browser profile cancels an outstanding desktop confirmation', async t => {
  const { request, started, question, answer } = fixture();
  const completion = Promise.withResolvers<string>();
  const bridge = new BrowserBridge(
    async (method, args, profile) => {
      assert.equal(method, 'previewStart');
      try {
        await request(args, profile);
        completion.resolve('started');
      } catch (error) {
        completion.resolve(String(error));
      }
    },
    () => {},
  );
  t.after(() => bridge.stop());
  const secret = randomUUID();
  const id = createHash('sha256').update(secret).digest('hex');
  const endpoint = await bridge.start({ profiles: [{ id, name: 'Edge · test' }] });
  const socket = new WebSocket(`ws://127.0.0.1:${endpoint.port}/arkride`, { headers: { origin } });
  await once(socket, 'open');
  socket.send(JSON.stringify({ token: endpoint.token }));
  await once(socket, 'message');
  socket.send(JSON.stringify({ secret, browser: 'Edge' }));
  await once(socket, 'message');
  socket.send(JSON.stringify({ id: 1, method: 'previewStart', args: ['s1'] }));
  assert.match(await question, /Edge · test/);
  bridge.manage('revoke', id);
  answer(true);
  assert.match(await completion.promise, /changed/);
  assert.deepEqual(started, []);
});
