import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { type ArchivedProject, findArchived } from '../src/main/archive.ts';

const entry = (id: string, ...parts: string[]): ArchivedProject => ({ project: { id, name: parts.at(-1)!, path: resolve(...parts) }, sessions: [] });
const found = (archived: ArchivedProject[], ...parts: string[]) => {
  const match = findArchived(archived, join(...parts));
  return match && [match.entry.project.id, match.moved];
};

test('the folder a project was archived from brings it back, over a same-named one archived later', () => {
  const archived = [entry('here', 'work', 'Shop'), entry('other', 'old', 'shop')];
  // Case and a trailing separator do not make it another folder.
  assert.deepEqual(found(archived, resolve('WORK', 'shop'), '/'), ['here', false]);
});

test('a folder of the same name elsewhere finds the one archived last, marked as moved', () => {
  const archived = [entry('first', 'a', 'shop'), entry('last', 'b', 'shop'), entry('else', 'c', 'site')];
  assert.deepEqual(found(archived, resolve('d', 'Shop')), ['last', true]);
});

test('another name, or a drive root, finds nothing', () => {
  assert.equal(found([entry('one', 'a', 'shop')], resolve('a', 'shop-2')), undefined);
  assert.equal(found([entry('one', 'a', 'shop')], resolve('/')), undefined);
});
