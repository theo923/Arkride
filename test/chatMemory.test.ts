import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as ChatMemory from '../src/renderer/chatMemory.ts';
import { itemKeys } from '../src/shared/itemKeys.ts';
import type { Item } from '../src/shared/types.ts';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
});
// Dynamic: the module reads localStorage as it loads, so the stub comes first.
const { anchors, boxes, flush, forgetChat, keepSessions, remember, views } = await import('../src/renderer/chatMemory.ts');

/** The module as a restarted app reads it: a new query loads it anew. */
const restart = (): Promise<typeof ChatMemory> => import(`../src/renderer/chatMemory.ts?${Math.random()}`);

test('forgetting an owner takes what is below it and nothing that only starts alike', () => {
  for (const key of ['s/a', 's/a.b', 's/a/x', 's/a:3', 's/ab', 's/ab:3', 'sa']) anchors.set(key, { key: 'k', offset: 0 });
  forgetChat('s/a');
  assert.deepEqual([...anchors.keys()], ['s/ab', 's/ab:3', 'sa']);

  views.set('s', { layout: 'main', workerId: null });
  views.set('s2', { layout: 'split', workerId: null });
  forgetChat('s');
  assert.deepEqual([...views.keys()], ['s2']);
  assert.deepEqual([...anchors.keys()], ['sa']);
  anchors.clear();
  views.clear();
});

test('what is kept outlives a restart, the last viewed session last', async () => {
  remember(views, 'one', { layout: 'workers', workerId: 'Scout' });
  remember(views, 'two', { layout: 'main', workerId: null });
  remember(views, 'one', { layout: 'split', workerId: null });
  remember(anchors, 'one/', { key: 'tool:c1', offset: -12 });
  remember(boxes, 'one/:tool:c1:output', 'end');
  flush();

  const next = await restart();
  assert.deepEqual([...next.views.keys()], ['two', 'one']);
  assert.deepEqual(next.anchors.get('one/'), { key: 'tool:c1', offset: -12 });
  assert.equal(next.boxes.get('one/:tool:c1:output'), 'end');
});

test('sessions removed while the app was closed are forgotten on disk too', async () => {
  remember(anchors, 'gone/Scout', { key: 'k', offset: 0 });
  keepSessions(new Set(['one']));
  flush();

  const next = await restart();
  assert.deepEqual([...next.views.keys()], ['one']);
  assert.deepEqual([...next.anchors.keys()], ['one/']);
});

test('storage is bounded, the longest untouched going first', () => {
  for (let at = 0; at < 1001; at++) remember(boxes, `one/:${at}`, at);
  assert.equal(boxes.size, 1000);
  assert.equal(boxes.has('one/:0'), false);
  assert.equal(boxes.has('one/:1000'), true);
  flush();
});

test('a transcript read back from disk names its items as the live one did, without any message text', () => {
  const saved: Item[] = [
    { kind: 'user', from: 'you', text: 'continue' },
    { kind: 'thinking', text: 'a thought long enough that its start is settled early' },
    { kind: 'tool', callId: 'c1', name: 'read', args: {}, status: 'done', output: '' },
    { kind: 'rule', name: 'r', text: 'as read from disk' },
    { kind: 'user', from: 'you', text: 'continue' },
  ];
  const live: Item[] = [
    saved[0]!,
    { kind: 'notice', level: 'warning', text: 'Retrying' },
    { kind: 'thinking', text: 'a thought long enough that its start is settled', live: true },
    saved[2]!,
    { kind: 'rule', name: 'r', text: 'as the event worded it' },
    saved[4]!,
  ];

  const keys = itemKeys(live);
  assert.deepEqual(keys.toSpliced(1, 1), itemKeys(saved));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(!keys.join().includes('continue'));
});
