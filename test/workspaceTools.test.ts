import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { checkpoints } from '../src/main/checkpoints.ts';
import { cleanupPreviews, startPreview, workspaceTools } from '../src/main/workspaceTools.ts';
import type { AppSnapshot } from '../src/shared/types.ts';

function fixture(t: TestContext, git = true, id = 'a') {
  const folder = mkdtempSync(join(tmpdir(), 'arkride-checkpoint-'));
  const root = join(folder, 'project');
  mkdirSync(root);
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const path = (file: string) => join(root, file);
  const write = (file: string, value: string) => writeFileSync(path(file), value);
  const read = (file: string) => readFileSync(path(file), 'utf8');
  write('.gitignore', 'secret.txt\n');
  write('secret.txt', 'private');
  write('tracked.txt', 'before');
  if (git) {
    const run = (...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true });
    run('init', '-q');
    run('add', 'tracked.txt');
  }
  write('untracked.txt', 'initial');
  const app = { sessions: [{ id, projectId: 'p', running: false }] } as AppSnapshot;
  const tools = workspaceTools({ folder, cwd: () => root, app: () => app });
  return { folder, root, path, write, read, tools, app };
}

test('restores only selected files, rejects stale state and supports undo of an all-files restore', async t => {
  const { folder, root, path, write, read, tools } = fixture(t);
  write('tracked.txt', 'unsaved');
  const saved = await tools.checkpointSave('a', 'Before edit');
  assert.equal(saved.count, 3);
  const store = await checkpoints(folder, 'a', root);
  assert.deepEqual(await store.list(), [saved]);
  write('tracked.txt', 'after');
  unlinkSync(path('untracked.txt'));
  write('new.txt', 'keep');
  const comparison = await tools.checkpointCompare('a', saved.id);
  assert.deepEqual(
    comparison.files.map(file => [file.path, file.action]),
    [
      ['new.txt', 'Remove'],
      ['tracked.txt', 'Replace'],
      ['untracked.txt', 'Recreate'],
    ],
  );
  await assert.rejects(tools.checkpointRestore('a', saved.id, comparison.revision, ['../unsafe']), /Choose changed/);
  write('new.txt', 'late');
  await assert.rejects(tools.checkpointRestore('a', saved.id, comparison.revision, ['tracked.txt']), /Files changed/);
  assert.equal(read('tracked.txt'), 'after');
  const next = await store.compare(saved.id);
  await tools.checkpointRestore('a', saved.id, next.revision, ['tracked.txt']);
  assert.equal(read('tracked.txt'), 'unsaved');
  assert.equal(read('new.txt'), 'late');
  assert.ok(!existsSync(path('untracked.txt')));
  const all = await store.compare(saved.id);
  const recovery = await tools.checkpointRestore(
    'a',
    saved.id,
    all.revision,
    all.files.map(file => file.path),
  );
  assert.equal(read('untracked.txt'), 'initial');
  assert.ok(!existsSync(path('new.txt')));
  assert.equal(read('secret.txt'), 'private');
  const undo = await store.compare(recovery.id);
  await tools.checkpointRestore(
    'a',
    recovery.id,
    undo.revision,
    undo.files.map(file => file.path),
  );
  assert.equal(read('new.txt'), 'late');
  assert.ok(!existsSync(path('untracked.txt')));
  assert.equal(execFileSync('git', ['show', ':tracked.txt'], { cwd: root, encoding: 'utf8', windowsHide: true }), 'before');
});

test('plain folders respect ignore rules without creating a project repository; busy sessions cannot write', async t => {
  const { tools, app, path } = fixture(t, false);
  const saved = await tools.checkpointSave('a', 'Plain');
  assert.equal(saved.count, 3);
  assert.ok(!existsSync(path('.git')));
  app.sessions[0].running = true;
  await assert.rejects(tools.checkpointSave('a', 'Busy'), /idle/);
  await assert.rejects(tools.checkpointRestore('a', saved.id, '', ['tracked.txt']), /idle/);
});

test('refuses ignored replacements and links instead of writing through them', async t => {
  const { tools, folder, path, write, read } = fixture(t);
  const saved = await tools.checkpointSave('a', 'Original');
  write('.gitignore', 'secret.txt\nuntracked.txt\n');
  write('untracked.txt', 'private');
  const diff = await tools.checkpointCompare('a', saved.id);
  await assert.rejects(tools.checkpointRestore('a', saved.id, diff.revision, ['untracked.txt']), /ignored/);
  assert.equal(read('untracked.txt'), 'private');
  const outside = join(folder, 'outside');
  mkdirSync(outside);
  unlinkSync(path('tracked.txt'));
  symlinkSync(outside, path('tracked.txt'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.checkpointSave('a', 'Linked'), /link|Unsafe/);
});

test('two independent HTTP previews run from their own copies and stop separately', async t => {
  t.after(() => cleanupPreviews());
  const a = fixture(t),
    b = fixture(t, true, 'b');
  async function launch(id: string, root: string) {
    const signal = createServer(socket => socket.end());
    signal.listen(0, '127.0.0.1');
    await once(signal, 'listening');
    const port = (signal.address() as AddressInfo).port;
    const started = once(signal, 'connection');
    writeFileSync(
      join(root, 'serve.cjs'),
      `require('node:http').createServer((_,res)=>res.end(${JSON.stringify(id)})).listen(Number(process.argv[2]),process.argv[3],()=>require('node:net').connect(${port},'127.0.0.1').end())`,
    );
    try {
      await startPreview(id, root, 'node serve.cjs {port} {host}', () => assert.ok(existsSync(root)));
      await started;
    } finally {
      signal.close();
    }
  }
  await launch('a', a.root);
  await launch('b', b.root);
  const first = await a.tools.previewStatus('a');
  assert.equal(first?.state, 'Ready');
  assert.ok(first);
  assert.equal(await (await fetch(first.url)).text(), 'a');
  assert.equal((await a.tools.previewStop('a'))?.running, false);
  // The second copy is independent even when the first session stops.
  const second = await b.tools.previewStatus('b');
  assert.ok(second);
  assert.notEqual(first.url, second.url);
  assert.equal(await (await fetch(second.url)).text(), 'b');
  cleanupPreviews('b');
  assert.equal(await b.tools.previewStatus('b'), null);
});
