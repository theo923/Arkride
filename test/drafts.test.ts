import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginSend, dropDrafts, editDraft, endSend, holdDraftTiles, readDraft } from '../src/renderer/drafts.ts';

const held = new Set<string>();
holdDraftTiles(key => {
  held.add(key);
  return () => void held.delete(key);
});

const image = (data: string) => ({ mimeType: 'image/png', data });
const type = (key: string, text: string) => editDraft(key, () => ({ text }));

test('each key keeps its own draft, and only an unsent one holds a tile', () => {
  type('a', 'for a');
  type('a/w', 'for the worker');
  assert.equal(readDraft('a').text, 'for a');
  assert.equal(readDraft('a/w').text, 'for the worker');
  assert.equal(readDraft('b').text, '');
  assert.ok(held.has('a/w'));
  type('a/w', ' ');
  assert.equal(readDraft('a/w').text, ' ');
  assert.ok(!held.has('a/w'));
});

test('an image read after the user moved on lands in its own draft', () => {
  const pending = image('');
  editDraft('late', () => ({ images: [pending] }));
  type('other', 'elsewhere');
  editDraft('late', draft => ({ images: draft.images.map(entry => (entry === pending ? image('bytes') : entry)) }));
  assert.deepEqual(readDraft('late').images, [image('bytes')]);
  assert.deepEqual(readDraft('other').images, []);
});

test('a sent draft is cleared, stays held until answered, and success leaves nothing', () => {
  type('sent', 'hello');
  beginSend('sent');
  assert.equal(readDraft('sent').text, '');
  assert.ok(held.has('sent'));
  endSend('sent');
  assert.ok(!held.has('sent'));
});

test('a refused message comes back as it was', () => {
  editDraft('refused', () => ({ text: '  spaced  ', images: [image('one')] }));
  endSend('refused', beginSend('refused'));
  assert.equal(readDraft('refused').text, '  spaced  ');
  assert.deepEqual(readDraft('refused').images, [image('one')]);
});

test('a refused message gets its files back, ahead of those attached since', () => {
  const file = (path: string) => ({ name: path, path });
  editDraft('files', () => ({ files: [file('a.txt')] }));
  assert.ok(held.has('files'));
  const message = beginSend('files');
  assert.deepEqual(readDraft('files').files, []);
  editDraft('files', () => ({ files: [file('a.txt'), file('b.txt')] }));
  endSend('files', message);
  assert.deepEqual(readDraft('files').files, [file('a.txt'), file('b.txt')]);
});

const tab = (id: number) => ({ id, title: `Tab ${id}`, url: `https://example.com/${id}`, current: false });

test('a refused message gets its tabs back, each once, and a tab alone is a message', () => {
  editDraft('tabs', () => ({ tabs: [tab(1)] }));
  assert.ok(held.has('tabs'));
  const message = beginSend('tabs');
  assert.deepEqual(message.tabs, [tab(1)]);
  assert.deepEqual(readDraft('tabs').tabs, []);
  editDraft('tabs', () => ({ tabs: [tab(1), tab(2)] }));
  endSend('tabs', message);
  assert.deepEqual(readDraft('tabs').tabs, [tab(1), tab(2)]);
});

test('a text-only send leaves the attachments, and a refusal gives only the text back', () => {
  editDraft('bare', () => ({ text: '/clear', images: [image('one')], files: [{ name: 'a', path: 'a' }], tabs: [tab(1)] }));
  const message = beginSend('bare', true);
  assert.deepEqual(message, { text: '/clear', images: [], files: [], tabs: [] });
  endSend('bare', message);
  const { text, images, files, tabs } = readDraft('bare');
  assert.deepEqual([text, images.length, files.length, tabs.length], ['/clear', 1, 1, 1]);
});

test('web search stays on through sending, accepted or refused', () => {
  editDraft('search', () => ({ text: 'look', search: true }));
  beginSend('search');
  assert.equal(readDraft('search').search, true);
  endSend('search');
  assert.equal(readDraft('search').search, true);
  editDraft('search', () => ({ text: 'again' }));
  endSend('search', beginSend('search'));
  assert.equal(readDraft('search').search, true);
});

test('a draft with only web search on is kept but holds no tile', () => {
  editDraft('only-search', () => ({ search: true }));
  assert.equal(readDraft('only-search').search, true);
  assert.ok(!held.has('only-search'));
});

test('a refused message goes above what was typed since, keeping both sets of images', () => {
  editDraft('both', () => ({ text: 'first', images: [image('one')] }));
  const message = beginSend('both');
  editDraft('both', () => ({ text: 'second', images: [image('two')] }));
  endSend('both', message);
  assert.equal(readDraft('both').text, 'first\nsecond');
  assert.deepEqual(readDraft('both').images, [image('one'), image('two')]);
});

test('removal drops the drafts below it, and a late refusal does not bring them back', () => {
  for (const key of ['s', 's/w', 's/w.child', 's/w2', 's2']) type(key, key);
  const message = beginSend('s/w');
  dropDrafts('s/w');
  endSend('s/w', message);
  assert.deepEqual(
    ['s', 's/w', 's/w.child', 's/w2', 's2'].map(key => readDraft(key).text),
    ['s', '', '', 's/w2', 's2'],
  );
  assert.ok(!held.has('s/w') && !held.has('s/w.child'));
  dropDrafts('s');
  assert.deepEqual(
    ['s', 's/w2', 's2'].map(key => readDraft(key).text),
    ['', '', 's2'],
  );
});
