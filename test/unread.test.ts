import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppSnapshot, Status } from '../src/shared/types.ts';

const stored = new Map<string, string>([['unread', '["gone"]']]);
let onVisibility = () => {};
let push: (message: unknown) => void = () => {};
const page = { hidden: false, addEventListener: (_: string, listener: () => void) => void (onVisibility = listener) };
const snapshot = (statuses: Record<string, Status>) =>
  ({
    projects: [{ id: 'p' }],
    settings: { webui: { url: '' } },
    sessions: Object.entries(statuses).map(([id, status], updatedAt) => ({ id, status, projectId: 'p', updatedAt })),
  }) as unknown as AppSnapshot;

Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) },
  matchMedia: () => ({ matches: false }),
  document: page,
  window: {
    arkride: {
      onPush: (listener: typeof push) => void (push = listener),
      // Everything but the first snapshot stays pending.
      call: (method: string) => (method === 'snapshot' ? Promise.resolve(snapshot({ a: 'running', b: 'running', old: 'completed' })) : new Promise(() => {})),
    },
  },
});
// Dynamic: the store reads these globals as it loads.
const { openSession, start } = await import('../src/renderer/store.ts');

const unread = () => JSON.parse(stored.get('unread')!) as string[];
const app = (statuses: Record<string, Status>) => push({ type: 'app', app: snapshot(statuses) });

test('a session finishing out of sight is unread until it is seen', async () => {
  await start(); // opens `old`, the latest
  assert.deepEqual(unread(), []);

  app({ a: 'completed', b: 'running', old: 'completed', fresh: 'completed' });
  assert.deepEqual(unread(), ['a']);
  void openSession('a');
  assert.deepEqual(unread(), []);

  app({ a: 'running', b: 'running' });
  app({ a: 'failed', b: 'running' });
  assert.deepEqual(unread(), [], 'selected and visible');

  page.hidden = true;
  app({ a: 'running', b: 'aborted' });
  app({ a: 'idle', b: 'aborted' });
  assert.deepEqual(unread().sort(), ['a', 'b']);
  page.hidden = false;
  onVisibility();
  assert.deepEqual(unread(), ['b']);

  app({ a: 'idle', b: 'running' });
  assert.deepEqual(unread(), [], 'at work again');
});
