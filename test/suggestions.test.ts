import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOpenItems, parseSuggestions, parseSummary, parseTitle, SUGGESTIONS_LANG, SUMMARY_LANG, TITLE_LANG, withoutBlocks } from '../src/shared/suggestions.ts';

const block = (...lines: string[]) => `\`\`\`${SUGGESTIONS_LANG}\n${lines.join('\n')}\n\`\`\``;

test("the ideas are the lines of the reply's block, without their markers", () => {
  assert.deepEqual(parseSuggestions(`Done.\n\n${block('- Add a test', '* Fix the **docs**', '', '-   ', '- Bump it  ')}`), ['Add a test', 'Fix the **docs**', 'Bump it']);
  assert.deepEqual(parseSuggestions(block('1. One', '2) Two')), ['One', 'Two']);
  assert.deepEqual(parseSuggestions(block('- a', '- b', '- c', '- d')), ['a', 'b', 'c']);
  assert.deepEqual(parseSuggestions('Done.\n\n- not an idea'), []);
});

test('CRLF and a block left open at the end of the reply are read', () => {
  assert.deepEqual(parseSuggestions(`Done.\r\n\r\n${block('- a', '- b').replaceAll('\n', '\r\n')}\r\n`), ['a', 'b']);
  assert.deepEqual(parseSuggestions(`Done.\n\n\`\`\`${SUGGESTIONS_LANG}\n- a\n- b`), ['a', 'b']);
});

test('only the last block of its own language counts, not one quoted in another fence', () => {
  assert.deepEqual(parseSuggestions(`${block('- old')}\n\n${block('- new')}`), ['new']);
  assert.deepEqual(parseSuggestions('```sh\n- a\n```'), []);
  assert.deepEqual(parseSuggestions(`\`\`\`\`markdown\n${block('- quoted')}\n\`\`\`\``), []);
});

const summary = (...lines: string[]) => `\`\`\`${SUMMARY_LANG}\n${lines.join('\n')}\n\`\`\``;

test("the summary is the reply's last block on one line, cut at 240 characters", () => {
  assert.equal(parseSummary(`${summary('Old.')}\n\n${summary('- Fixed the login.', '', '- Tests pass.')}\n\n${block('- a')}`), 'Fixed the login. Tests pass.');
  assert.equal(parseSummary(summary('x'.repeat(300))), 'x'.repeat(240));
  assert.equal(parseSummary(summary('')), undefined);
  assert.equal(parseSummary(`\`\`\`\`markdown\n${summary('quoted')}\n\`\`\`\``), undefined);
  assert.equal(parseSummary(block('- a')), undefined);
});

const title = (...lines: string[]) => `\`\`\`${TITLE_LANG}\n${lines.join('\n')}\n\`\`\``;

test("the title is the first line of the reply's last block, cut at 80 characters", () => {
  assert.equal(parseTitle(`${title('Old')}\n\n${title('', '- Login fix', 'More')}\n\n${summary('Did it.')}`), 'Login fix');
  assert.equal(parseTitle(title('x'.repeat(100))), 'x'.repeat(80));
  assert.equal(parseTitle(title('')), undefined);
  assert.equal(parseTitle(summary('Did it.')), undefined);
  assert.equal(parseTitle(`\`\`\`\`markdown\n${title('quoted')}\n\`\`\`\``), undefined);
});

test('only explicit open-item changes count; a quoted or cut-off resolution cannot hide work', () => {
  const changes = '```arkride-open-items\r\nblocked db No access\r\nresolved export\r\nresolved all items\r\n```';
  assert.deepEqual(parseOpenItems(changes), [
    { id: 'db', kind: 'blocked', text: 'No access' },
    { id: 'export', kind: 'resolved' },
  ]);
  assert.deepEqual(parseOpenItems(changes.slice(0, -3)), [{ id: 'db', kind: 'blocked', text: 'No access' }]);
  assert.deepEqual(parseOpenItems(`\`\`\`\`md\n${changes}\n\`\`\`\`\n${block('unfinished item Optional')}`), []);
  assert.equal(withoutBlocks(`Report\n${changes}`), 'Report');
});

test('the reply without its blocks keeps the rest', () => {
  const code = '```sh\nls\n```';
  assert.equal(withoutBlocks(`Done.\n\n${code}\n\n${title('Listing')}\n\n${summary('Did it.')}\n\n${block('- a')}\n`), `Done.\n\n${code}`);
  assert.equal(withoutBlocks(`Done.\r\n\r\n${block('- a').replaceAll('\n', '\r\n')}`), 'Done.');
  assert.equal(withoutBlocks('Done.'), 'Done.');
});
