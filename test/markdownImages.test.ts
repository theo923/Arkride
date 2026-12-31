import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Marked } from 'marked';
import { imageRenderer, replyImagePaths } from '../src/shared/markdownImages.ts';

const marked = new Marked({ gfm: true, renderer: imageRenderer });
const render = (text: string) => marked.parse(text, { async: false });

test('Before and After table cells both display and retain Windows screenshots', () => {
  const reply = String.raw`| Before | After |
| --- | --- |
| ![Before](C:/UI%20shots/before.png) | ![After](<d:\UI shots\after.png>) |`;
  const html = render(reply);
  assert.ok(html.includes('<td><img class="local-image" data-path="C:/UI shots/before.png"'));
  assert.ok(html.includes('<td><img class="local-image" data-path="d:\\UI shots\\after.png"'));
  assert.deepEqual(replyImagePaths(reply), ['C:/UI shots/before.png', 'd:\\UI shots\\after.png']);
});

test('file URLs decode once and POSIX and project paths keep their roots', () => {
  const reply = '![a](file:///C:/My%20Project/a.png) ![b](file:///tmp/100%2520.png) ![c](/tmp/c.png) ![d](shots/d.png) ![e](file://host/share/e.png)';
  const paths = ['C:/My Project/a.png', '/tmp/100%20.png', '/tmp/c.png', 'shots/d.png', '//host/share/e.png'];
  const html = render(reply);
  for (const path of paths) assert.ok(html.includes(`data-path="${path}"`), path);
  assert.deepEqual(replyImagePaths(reply), paths);
});

test('image paths and descriptions cannot break out of HTML attributes', () => {
  const reply = '![" onload="bad](shots/a%22%26%3Cb%3E.png)';
  const html = render(reply);
  assert.ok(html.includes('data-path="shots/a&quot;&amp;&lt;b&gt;.png"'));
  assert.ok(html.includes('alt="&quot; onload=&quot;bad"'));
  assert.deepEqual(replyImagePaths(reply), ['shots/a"&<b>.png']);
});

test('remote images, ordinary links and Markdown examples never request local image reads', () => {
  const reply = ['![web](https://example.org/a.png) ![other](custom:picture.png) [link](C:/link.png)', '`![inline](inline.png)`', '```md\n![sample](sample.png)\n```'].join('\n\n');
  assert.doesNotMatch(render(reply), /data-path=/);
  assert.deepEqual(replyImagePaths(reply), []);
});
