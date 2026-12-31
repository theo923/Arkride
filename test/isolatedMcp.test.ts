import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isolatedServers, listMcp, removeMcp, saveMcp, setMcpEnabled } from '../src/main/mcp.ts';

test('Isolated MCP grants apply only to one profile and one unchanged definition', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true }));
  const normal = { user: join(folder, 'normal.json') };
  const files = { user: join(folder, 'restricted.json'), isolated: true };
  const server = { scope: 'user', name: 'sample', transport: 'stdio', command: 'lookup' } as const;
  const second = { user: join(folder, 'second.json'), isolated: true };
  saveMcp(second, server);
  saveMcp(normal, server);
  const original = await readFile(normal.user, 'utf8');
  assert.throws(() => isolatedServers(normal));
  assert.throws(() => isolatedServers({ ...files, project: normal.user }));
  assert.throws(() => saveMcp(files, { ...server, scope: 'project' }));
  saveMcp(files, { ...server, env: { TOKEN: 'private-value' } });
  assert.equal(listMcp(files)[0]!.enabled, false);
  assert.doesNotMatch(JSON.stringify(listMcp(files)), /private-value/);
  assert.deepEqual(isolatedServers(files), []);
  setMcpEnabled(files, 'user', 'sample', true);
  saveMcp(files, { ...server, env: { TOKEN: null } });
  assert.deepEqual(isolatedServers(files), ['sample']);
  assert.deepEqual(isolatedServers(second), []);
  setMcpEnabled(second, 'user', 'sample', true);
  saveMcp(files, { ...server, args: ['changed'] });
  assert.deepEqual(isolatedServers(files), []);
  setMcpEnabled(files, 'user', 'sample', true);
  setMcpEnabled(files, 'user', 'sample', false);
  assert.deepEqual(isolatedServers(files), []);
  removeMcp(files, 'user', 'sample');
  assert.deepEqual(listMcp(files), []);
  assert.deepEqual(isolatedServers(second), ['sample']);
  assert.equal(await readFile(normal.user, 'utf8'), original);
});

test('Isolated MCP rejects ambiguous names and ignores implicit or overridden MCP grants', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true }));
  const files = { user: join(folder, 'mcp.json'), isolated: true };
  const server = { command: 'sample', enabled: true };
  const mcpServers = { implicit: { command: 'sample' }, denied: server, off: { ...server, enabled: false }, allowed: server };
  await writeFile(files.user, JSON.stringify({ mcpServers, enabledServers: ['implicit', 'off'], disabledServers: ['denied'] }));
  assert.deepEqual(isolatedServers(files), ['allowed']);
  for (const name of ['Allowed', 'one,two', 'bad-name']) {
    assert.throws(() => saveMcp(files, { scope: 'user', name, transport: 'stdio', command: 'other' }));
  }
  for (const data of [{ mcpServers: { allowed: server, Allowed: server } }, { mcpServers: { 'bad-name': server } }, { mcpServers, disabledServers: 'allowed' }]) {
    await writeFile(files.user, JSON.stringify(data));
    assert.throws(() => isolatedServers(files));
  }
});
