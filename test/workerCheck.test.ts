import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import { clampTokenCheck, WORKER_TOKEN_CHECK } from '../src/shared/limits.ts';
import { workerCheckArgs } from '../src/main/workerCheck.ts';

/** Loads the generated extension into a fake `pi`. */
async function load(t: TestContext, step: number, kind: 'main' | 'sub' = 'sub') {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'check.ts');
  workerCheckArgs(file, step);
  let handler: (event: unknown, ctx: unknown) => void = () => {};
  const sent: string[] = [];
  // Dynamic: the module under test is written just above.
  (await import(pathToFileURL(file).href)).default({
    on: (_name: string, on: typeof handler) => (handler = on),
    sendMessage: (message: { content: string }) => sent.push(message.content),
  });
  const emit = (message: object) => handler({ message }, { agent: { kind } });
  const spend = (usage: object, stopReason = 'toolUse') => emit({ role: 'assistant', content: [], usage, stopReason });
  return { sent, emit, spend };
}

test('nudges once per multiple passed, not below it, and not for cache reads', async t => {
  const { sent, spend } = await load(t, 1000);
  spend({ input: 400, output: 300, cacheWrite: 299, cacheRead: 50_000 });
  assert.equal(sent.length, 0);
  spend({ output: 1 });
  spend({ output: 10 });
  assert.equal(sent.length, 1);
  // One message across several multiples sends one.
  spend({ input: 3500 });
  spend({ output: 1 });
  assert.equal(sent.length, 2);
});

test('counts anew for a follow-up, but not for a message of another worker', async t => {
  const { sent, emit, spend } = await load(t, 1000);
  const irc = (from: string) => ({ role: 'custom', content: `<irc>\nIncoming IRC message from agent \`${from}\`:\n\nMore\n</irc>` });
  spend({ input: 900 });
  emit(irc('Main'));
  spend({ input: 900 });
  assert.equal(sent.length, 0);
  emit(irc('OtherEngineer'));
  spend({ input: 100 });
  assert.equal(sent.length, 1);
  emit({ role: 'user', content: 'Again' });
  spend({ input: 999 });
  assert.equal(sent.length, 1);
});

test('does not wake a finished worker', async t => {
  const { sent, spend } = await load(t, 1000);
  spend({ input: 5000 }, 'stop');
  assert.equal(sent.length, 0);
});

test('is silent in the main session', async t => {
  const { sent, spend } = await load(t, 1000, 'main');
  spend({ input: 5000 });
  assert.equal(sent.length, 0);
});

test('0 passes no extension, and a file without the setting gets the default', () => {
  const file = join(tmpdir(), 'arkride-check-off.ts');
  assert.deepEqual(workerCheckArgs(file, 0), []);
  assert.equal(existsSync(file), false);
  assert.deepEqual([undefined, -5, 1500.7, 0].map(clampTokenCheck), [WORKER_TOKEN_CHECK, 0, 1500, 0]);
});
