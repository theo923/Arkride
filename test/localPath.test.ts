import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openLocalPath } from '../src/main/localPath.ts';

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'arkride-links-'));
  t.after(() => rm(base, { recursive: true }));
  const project = join(base, 'Arkride');
  const extension = join(project, 'dist', 'extension');
  const temp = join(base, 'temp');
  await mkdir(extension, { recursive: true });
  await mkdir(temp);
  const opened: string[] = [];
  const revealed: string[] = [];
  const shell = {
    async openPath(path: string) {
      opened.push(path);
      return '';
    },
    showItemInFolder(path: string) {
      revealed.push(path);
    },
  };
  const open = (href: string) => openLocalPath(href, project, temp, shell);
  return { base, project, extension, temp, opened, revealed, shell, open };
}

test('dist/extension links open the real directory for native, forward-slash, relative and file URL destinations', async t => {
  const { extension, temp, opened, revealed, open } = await fixture(t);
  const real = await realpath(extension);
  for (const href of ['dist/extension', extension, extension.replaceAll('\\', '/'), pathToFileURL(extension).href]) {
    await open(href);
    assert.equal(opened.pop(), real);
  }
  const folder = join(temp, 'unpacked extension');
  await mkdir(folder);
  await open(pathToFileURL(folder).href);
  assert.deepEqual(opened, [await realpath(folder)]);
  assert.deepEqual(revealed, []);
});

test('escaped file names are revealed without executing them; folder launch failures propagate', async t => {
  const { project, opened, revealed, shell, open } = await fixture(t);
  const file = join(project, 'run me.cmd');
  await writeFile(file, '');
  await open('run%20me.cmd');
  assert.deepEqual(revealed, [await realpath(file)]);
  assert.deepEqual(opened, []);
  shell.openPath = async () => 'Folder unavailable';
  await assert.rejects(open('dist/extension'), /Folder unavailable/);
});

test('network, device, scheme and control-character destinations fail before any lookup', async () => {
  const shell = { openPath: async () => assert.fail(), showItemInFolder: () => assert.fail() };
  const missing = join(tmpdir(), 'arkride-no-such-root');
  const inputs = [
    '//host/share',
    '\\\\host\\share',
    '/\\host/share',
    '\\%2Fhost/share',
    '%5c%5chost/share',
    '\\\\?\\C:\\folder',
    '\\\\.\\pipe\\name',
    '\\??\\C:\\folder',
    'file://host/share',
    'file:////host/share',
    'file:///%5chost/share',
    'file:///%2Fhost/share',
    'https://example.org',
    'javascript:alert(1)',
    'data:text/plain,test',
    'C:relative',
    'bad\nname',
    'bad%00name',
    'bad%0dname',
    '',
  ];
  if (process.platform === 'win32') inputs.push('NUL', 'sub/COM1.txt', 'foo:alternate');
  for (const input of inputs) {
    await assert.rejects(openLocalPath(input, missing, missing, shell), /Network|device|Device|local path/, input);
  }
});

test('missing, traversing, prefix-sibling and symlink escape targets never reach the shell', async t => {
  const { base, project, opened, revealed, open } = await fixture(t);
  const outside = join(base, 'Arkride-other');
  await mkdir(outside);
  await symlink(outside, join(project, 'link'), 'junction');
  for (const href of [outside, '../Arkride-other', '%2e%2e/Arkride-other', 'link', '../not-even-present']) {
    await assert.rejects(open(href), /outside/);
  }
  await assert.rejects(open('missing'), { code: 'ENOENT' });
  assert.deepEqual(opened, []);
  assert.deepEqual(revealed, []);
});
