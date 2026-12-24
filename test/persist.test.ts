import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type Cipher, createSaver, createSecret, loadSaved } from '../src/main/persist.ts';

async function temp(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('a damaged saved file is moved aside with its content, never replaced', async t => {
  const folder = await temp(t);
  const file = join(folder, 'arkride.json');
  assert.deepEqual(loadSaved(file), {});
  const moved: string[] = [];
  for (const text of ['{"projects":', '[]', 'null', '7']) {
    await writeFile(file, text);
    const { data, damaged } = loadSaved(file);
    assert.equal(data, undefined);
    assert.equal(await readFile(damaged!, 'utf8'), text);
    moved.push(damaged!);
  }
  assert.equal(new Set(moved).size, 4);
  assert.equal((await readdir(folder)).length, 4);
  await writeFile(file, '{"projects":[]}');
  assert.deepEqual(loadSaved(file), { data: { projects: [] } });
});

test('a file that cannot be read is not taken for damaged', async t => {
  const folder = await temp(t);
  assert.throws(() => loadSaved(folder), { code: 'EISDIR' });
});

test('a failed save is reported once and retried by change, timer and quit', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let broken = true;
  let tries = 0;
  const reported: string[] = [];
  const saver = createSaver(
    () => {
      tries++;
      if (broken) throw new Error('EBUSY');
    },
    error => reported.push(error.message),
  );
  saver.save();
  saver.save();
  t.mock.timers.tick(10_000);
  assert.equal(tries, 3);
  assert.deepEqual(reported, ['EBUSY']);
  broken = false;
  t.mock.timers.tick(10_000);
  t.mock.timers.tick(60_000);
  assert.equal(tries, 4);
  saver.flush();
  assert.equal(tries, 4); // Nothing left to save.

  broken = true;
  saver.save();
  assert.equal(reported.length, 2); // A new failure is told again.
  broken = false;
  saver.flush();
  t.mock.timers.tick(60_000);
  assert.equal(tries, 6);
});

const base64 = (text: string) => Buffer.from(text).toString('base64');

/** Stores text as `<generation>:<text>`; an older generation asks to be encrypted again. */
const cipher: Cipher = {
  encryptStringAsync: async plain => Buffer.from(`2:${plain}`),
  decryptStringAsync: async encrypted => {
    const [generation, result] = encrypted.toString().split(':');
    if (result === undefined) throw new Error('cannot decrypt');
    return { result, shouldReEncrypt: generation !== '2' };
  },
};

test('a key that cannot be decrypted reads as none, is reported, and a new one works', async () => {
  let reports = 0;
  const secret = createSecret(cipher, () => reports++);
  assert.equal(await secret.read(''), undefined);
  assert.equal(secret.unreadable, false);
  assert.equal(await secret.read(base64('foreign')), undefined);
  assert.deepEqual([secret.value, secret.unreadable, reports], ['', true, 1]);
  assert.equal(await secret.write('new'), base64('2:new'));
  assert.deepEqual([secret.value, secret.unreadable], ['new', false]);
});

test('a key under an old system key is read and handed back encrypted again', async () => {
  const secret = createSecret(cipher, () => assert.fail());
  assert.equal(await secret.read(base64('1:old')), base64('2:old'));
  assert.equal(secret.value, 'old');
  assert.equal(await secret.read(base64('2:current')), undefined);
  assert.equal(secret.value, 'current');
});

test('a key entered while the saved one is still being decrypted wins', async () => {
  const decrypting = Promise.withResolvers<{ result: string; shouldReEncrypt: boolean }>();
  const secret = createSecret({ ...cipher, decryptStringAsync: () => decrypting.promise }, () => assert.fail());
  const reading = secret.read(base64('1:old'));
  await secret.write('new');
  decrypting.resolve({ result: 'old', shouldReEncrypt: true });
  assert.equal(await reading, undefined);
  assert.equal(secret.value, 'new');
});
