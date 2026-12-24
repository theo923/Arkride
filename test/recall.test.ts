import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMIT, persistable, recallList, remember, startList, step, type Walk } from '../src/renderer/recall.ts';

const send = (texts: string[]) => texts.reduce(remember, []);

test('keeps the newest messages in order, a repeat in a row once', () => {
  assert.deepEqual(send(['a', 'b', 'b', 'a']), ['a', 'b', 'a']);
  const many = send(Array.from({ length: LIMIT + 2 }, (_, index) => `${index}`));
  assert.equal(many.length, LIMIT);
  assert.equal(many[0], '2');
  assert.equal(many.at(-1), `${LIMIT + 1}`);
});

test('Up goes back to the oldest, Down returns and ends with the unsent draft and its images', () => {
  const list = ['first', 'second'];
  const draft = { text: 'unsent', images: ['picture'] };
  let walk: Walk<string> | null = null;
  const move = (by: -1 | 1) => {
    const next = step(walk, by, list, walk ? { text: 'other', images: [] } : draft);
    if (!next) return null;
    walk = next.walk;
    return next.value;
  };
  assert.equal(move(1), null);
  assert.deepEqual(move(-1), { text: 'second', images: [] });
  assert.deepEqual(move(-1), { text: 'first', images: [] });
  assert.equal(move(-1), null);
  assert.deepEqual(move(1), { text: 'second', images: [] });
  assert.deepEqual(move(1), draft);
  assert.equal(walk, null);
});

test('commands that may hold secrets are not written to disk', () => {
  const list = send(['go', '/mcp add x --token t', 'go', '/secrets', '/mcp:add y', '/mcp list', '/secretsmith']);
  assert.deepEqual(persistable(list), ['go', '/mcp list', '/secretsmith']);
});

test('the filter looks inside a /queue wrapper', () => {
  const secret = ['/queue /mcp add x --token t', '/queue:/mcp:add x', '/queue\n/mcp add x', '/queue /secrets add x'];
  const plain = ['/queue fix the login', '/queue /mcp list', '/queue explain /mcp add'];
  assert.deepEqual(persistable([...secret, ...plain]), plain);
});

test('a stored list is cleaned when read, and written back', () => {
  let stored = JSON.stringify({ project: ['go', '/queue /mcp add x --token t'] });
  globalThis.localStorage = {
    getItem: () => stored,
    setItem: (_key: string, value: string) => void (stored = value),
  } as unknown as Storage;
  assert.deepEqual(recallList('project', []), ['go']);
  assert.deepEqual(JSON.parse(stored), { project: ['go'] });
});

test("a project with nothing stored starts from the session's messages", () => {
  assert.deepEqual(startList(undefined, ['a', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(startList(['stored'], ['a']), ['stored']);
});
