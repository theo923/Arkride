import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalLink } from '../src/renderer/localLink.ts';

test('Markdown paths are local before the browser resolves them against the page URL', () => {
  for (const href of [
    'C:/work/dist/extension',
    'd:\\work\\dist\\extension',
    '/tmp/output',
    'dist/extension',
    './file name.txt',
    '../README.md',
    'README.md',
    'file:///C:/My%20Project',
    'file:///tmp/output',
  ]) {
    assert.equal(isLocalLink(href), true, href);
  }
});

test('web links, other schemes, network paths and page references are not local files', () => {
  for (const href of [
    '',
    '#section',
    '?q=one',
    'https://example.org',
    'http://example.org',
    'mailto:user@example.org',
    'javascript:alert(1)',
    ' javaScript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,hi',
    'custom+scheme:value',
    'C:relative',
    '//host/share',
    '\\\\host\\share',
    'file://host/share',
  ]) {
    assert.equal(isLocalLink(href), false, href);
  }
});
