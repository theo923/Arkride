import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serverInput } from '../src/renderer/mcpForm.ts';
import type { McpServer } from '../src/shared/types.ts';

const original: McpServer = {
  name: 'docs',
  scope: 'project',
  transport: 'stdio',
  command: 'node',
  args: ['', '  spaced ', 'two\nlines'],
  cwd: 'C:/Work folder',
  envKeys: ['TOKEN', 'OLD', 'KEY'],
  headerKeys: [],
  enabled: false,
};

test('editing a command keeps its scope, argument boundaries and checked secrets only', () => {
  const form = new FormData();
  form.set('command', 'bun');
  form.set('cwd', original.cwd!);
  form.set('args', original.args!.join('\n'));
  form.append('keepEnv', 'TOKEN');
  form.append('keepEnv', 'KEY');
  form.set('env', 'KEY=a=b\nNEW=value');
  assert.deepEqual(serverInput(form, 'stdio', original), {
    name: 'docs',
    scope: 'project',
    transport: 'stdio',
    command: 'bun',
    args: original.args,
    cwd: original.cwd,
    env: { TOKEN: null, KEY: 'a=b', NEW: 'value' },
  });
});

test('switching transport never copies variables into headers or headers into variables', () => {
  const form = new FormData();
  form.set('name', ' docs ');
  form.set('scope', 'user');
  form.set('url', 'https://example.org/mcp');
  form.set('headers', 'Authorization=Bearer abc==');
  form.set('command', 'npx');
  form.set('args', '-y\n\nserver');
  form.set('env', 'TOKEN=local');
  for (const transport of ['sse', 'http'] as const) {
    assert.deepEqual(serverInput(form, transport), { name: 'docs', scope: 'user', transport, url: 'https://example.org/mcp', headers: { Authorization: 'Bearer abc==' } });
  }
  assert.deepEqual(serverInput(form, 'stdio'), { name: 'docs', scope: 'user', transport: 'stdio', command: 'npx', args: ['-y', 'server'], cwd: '', env: { TOKEN: 'local' } });
});

test('invalid or repeated credentials block saving without echoing the value', () => {
  const form = new FormData();
  form.set('url', 'https://example.org/mcp');
  for (const line of ['secret', '=secret', 'X=first\nX=secret']) {
    form.set('headers', line);
    assert.throws(
      () => serverInput(form, 'http', original),
      (error: Error) => /variable or header/.test(error.message) && !error.message.includes('secret'),
    );
  }
});
