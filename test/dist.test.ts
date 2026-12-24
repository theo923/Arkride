import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { filesNaming, withPublicStamp } from '../scripts/public.ts';

async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arkride-dist-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'dist', 'main'), { recursive: true });
  return root;
}

test('the scan finds a private path in every way it is written', async t => {
  const root = await folder(t);
  const written = {
    'dist/main/native.js': String.raw`open("C:\Users\Sam\code\app\x")`,
    'dist/main/forward.js': 'file:///C:/Users/Sam/code',
    'dist/main/json.json': JSON.stringify({ repo: String.raw`C:\Users\Sam\code` }),
    'dist/main/case.js': 'c:/users/sam/thing',
    'package.json': '{"cwd":"C:/Users/Sam"}',
    'dist/main/clean.js': 'C:/Users/Public and Users/Sam alone',
  };
  for (const [name, text] of Object.entries(written)) await writeFile(join(root, name), text);

  const found = filesNaming(root, ['dist', 'package.json'], [String.raw`C:\Users\Sam`]);
  assert.deepEqual(found.sort(), ['dist/main/case.js', 'dist/main/forward.js', 'dist/main/json.json', 'dist/main/native.js', 'package.json']);
  assert.deepEqual(filesNaming(root, ['dist'], ['/home/sam']), []);
});

test('the public stamp holds only the time, and the local one comes back even after a failure', async t => {
  const root = await folder(t);
  const file = join(root, 'dist', 'build.json');
  const local = JSON.stringify({ builtAt: 5, repo: '/home/sam/app', release: '/home/sam/app/release' });
  await writeFile(file, local);

  const seen = await withPublicStamp(file, async () => JSON.parse(await readFile(file, 'utf8')));
  assert.deepEqual(seen, { builtAt: 5 });
  assert.equal(await readFile(file, 'utf8'), local);

  await assert.rejects(
    withPublicStamp(file, () => Promise.reject(new Error('packaging failed'))),
    /packaging failed/,
  );
  assert.equal(await readFile(file, 'utf8'), local);
  assert.deepEqual(await readdir(join(root, 'dist')), ['build.json', 'main']);
});
