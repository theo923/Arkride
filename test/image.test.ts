import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dropSessionImages, imageExtension, readImage, readSessionImage } from '../src/main/image.ts';

test('pictures read from the project keep their format when saved', async t => {
  const project = await mkdtemp(join(tmpdir(), 'arkride-image-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const formats = { png: 'png', jpg: 'jpg', JPEG: 'jpg', gif: 'gif', webp: 'webp' };
  for (const [extension, expected] of Object.entries(formats)) {
    const file = `picture.${extension}`;
    await writeFile(join(project, file), Buffer.alloc(extension.length, 255));
    assert.equal(imageExtension(await readImage(file, project)), expected);
  }
});

test('settled pictures survive replacement and removal by session, reply and path', async t => {
  const project = await mkdtemp(join(tmpdir(), 'arkride-image-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const folder = join(project, 'data');
  const file = join(project, 'picture.png');
  const read = (session: string, key: string | undefined, path = 'picture.png') => readSessionImage(folder, session, path, project, key);
  await writeFile(file, 'a');
  assert.equal(await read('../one', undefined), 'data:image/png;base64,YQ==');
  await writeFile(file, 'b');
  const first = 'data:image/png;base64,Yg==';
  assert.deepEqual(await Promise.all([read('../one', '../reply'), read('../one', '../reply')]), [first, first]);
  await writeFile(file, 'c');
  const second = 'data:image/png;base64,Yw==';
  assert.equal(await read('../one', 'next'), second);
  assert.equal(await read('two', '../reply'), second);
  await writeFile(join(project, 'other.png'), 'd');
  assert.equal(await read('../one', '../reply', 'other.png'), 'data:image/png;base64,ZA==');
  await rm(file);
  assert.equal(await read('../one', '../reply'), first);
  assert.equal(await read('../one', 'next'), second);
  await assert.rejects(read('../one', undefined), { code: 'ENOENT' });
  await dropSessionImages(folder, '../one');
  await assert.rejects(read('../one', '../reply'), { code: 'ENOENT' });
  assert.equal(await read('two', '../reply'), second);
});

test('failed and oversized pictures can be retried, and deletion waits for a pending save', async t => {
  const project = await mkdtemp(join(tmpdir(), 'arkride-image-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const file = join(project, 'picture.png');
  const read = () => readSessionImage(project, 'session', 'picture.png', project, 'reply');
  await assert.rejects(read(), { code: 'ENOENT' });
  await writeFile(join(project, 'secret.txt'), 'x');
  await assert.rejects(readSessionImage(project, 'session', 'secret.txt', project, 'reply'), /Only png/);
  await writeFile(file, '');
  await truncate(file, 10 * 1024 * 1024 + 1);
  await assert.rejects(read(), /10 MB/);
  await writeFile(file, 'a');
  const pending = read();
  await dropSessionImages(project, 'session');
  assert.equal(await pending, 'data:image/png;base64,YQ==');
  await rm(file);
  await assert.rejects(read(), { code: 'ENOENT' });
});

test('a failed save still shows the source and retries when storage is available', async t => {
  const project = await mkdtemp(join(tmpdir(), 'arkride-image-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const folder = join(project, 'data');
  const file = join(project, 'picture.png');
  const read = () => readSessionImage(folder, 'session', 'picture.png', project, 'reply');
  await writeFile(folder, 'blocked');
  await writeFile(file, 'a');
  assert.equal(await read(), 'data:image/png;base64,YQ==');
  await rm(folder);
  await writeFile(file, 'b');
  assert.equal(await read(), 'data:image/png;base64,Yg==');
  await rm(file);
  assert.equal(await read(), 'data:image/png;base64,Yg==');
});

test('only supported image data URLs with canonical base64 can be saved', () => {
  for (const src of [null, {}, 'file:///a.png', 'https://example.com/a.png', 'data:image/svg+xml;base64,AAAA', 'data:image/jpg;base64,AAAA', 'data:image/png,AAAA']) {
    assert.equal(imageExtension(src), undefined);
  }
  for (const data of ['', 'AAA', 'A===', 'AB==', 'AAB=', 'AA==AAAA', 'AAA\n', 'AA A', 'AA-_']) {
    assert.equal(imageExtension(`data:image/png;base64,${data}`), undefined, data);
  }
});

test('the 10 MB limit counts decoded bytes even when the encoded lengths match', () => {
  const prefix = `data:image/png;base64,${'AAAA'.repeat(Math.floor((10 * 1024 * 1024) / 3))}`;
  assert.equal(imageExtension(`${prefix}AA==`), 'png');
  assert.equal(imageExtension(`${prefix}AAA=`), undefined);
});
