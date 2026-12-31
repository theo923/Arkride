import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { isPrivateModel, listIsolated, migrateIsolatedModel, removeIsolated, resolveIsolated, saveIsolated } from '../src/main/isolatedProfiles.ts';
import { isolatedId, isolatedModel } from '../src/shared/isolated.ts';

const input = { name: 'Example', model: 'sample/version-1', modelName: 'Sample', baseUrl: 'https://example.invalid/v1', projectId: 'first', apiKey: 'synthetic-test-input' };

function fixture(t: TestContext) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'isolated-profiles-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA']) {
    const saved = process.env[key];
    process.env[key] = home;
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  const omp = process.platform === 'win32' ? join(home, 'omp', 'omp.exe') : join(home, '.local', 'bin', 'omp');
  mkdirSync(dirname(omp), { recursive: true });
  writeFileSync(omp, '', { mode: 0o755 });
  const projects = ['first', 'second'].map(id => ({ id, name: id, path: join(home, id) }));
  for (const project of projects) mkdirSync(project.path);
  const registry = join(home, '.omp', 'arkride-isolated.json');
  const imports: { args: string[]; body: string; env: NodeJS.ProcessEnv }[] = [];
  const spawn = t.mock.method(childProcess, 'spawn', (_exe: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() });
    child.stdin.on('finish', () => {
      imports.push({ args, env: options.env, body: child.stdin.read().toString() });
      child.emit('close', 0);
    });
    return child;
  });
  return { home, projects, registry, imports, spawn };
}

test('Private credentials go only to the isolated profile on stdin, never to metadata or desktop', async t => {
  const { projects, registry, imports } = fixture(t);
  await saveIsolated(input, projects);
  const [visible] = listIsolated(projects);
  const { id } = visible;
  const local = resolveIsolated(id, projects[0].path);
  assert.equal(isolatedId(isolatedModel(id)), id);
  assert.equal(isolatedId(isolatedModel(id) + ':high'), undefined);
  assert.equal(local.profile, `arkride-${id}`);
  assert.deepEqual(imports[0].args, ['--profile', local.profile, 'auth', 'import', '-']);
  assert.deepEqual(JSON.parse(imports[0].body), { version: 1, credentials: [{ provider: local.provider, credential: { type: 'api_key', key: input.apiKey } }] });
  assert.ok(!JSON.stringify(imports[0].env).includes(input.apiKey));
  assert.ok(!readFileSync(registry, 'utf8').includes(input.apiKey));
  for (const field of ['apiKey', 'root', 'agent', 'profile', 'provider', 'omp']) assert.ok(!(field in visible));
  const selector = `${local.provider}/${local.model}`;
  assert.equal(isPrivateModel(selector), true);
  assert.equal(migrateIsolatedModel(selector, projects[0].path), isolatedModel(id));
  assert.equal(migrateIsolatedModel(selector, projects[1].path), selector);
  await saveIsolated({ ...input, name: 'Other' }, projects);
  const other = listIsolated(projects)[1];
  assert.notEqual(resolveIsolated(other.id).provider, local.provider);
  assert.notEqual(resolveIsolated(other.id).agent, local.agent);
  await removeIsolated(id);
  assert.throws(() => resolveIsolated(id));
  assert.ok(existsSync(local.agent));
  assert.deepEqual(listIsolated(projects), [other]);
});

test('Worker write access requires an explicit grant on a valid project binding', async t => {
  const { projects, registry, imports } = fixture(t);
  await assert.rejects(saveIsolated({ ...input, workerAccess: 'always' as never }, projects), /worker access/);
  assert.equal(imports.length, 0);
  await saveIsolated({ ...input, workerAccess: 'read-write' }, projects);
  const [profile] = listIsolated(projects);
  assert.equal(profile.workerAccess, 'read-write');
  assert.equal(resolveIsolated(profile.id, projects[0].path).workerAccess, 'read-write');
  assert.throws(() => resolveIsolated(profile.id, projects[1].path));
  await saveIsolated({ ...input, id: profile.id, apiKey: '' }, projects);
  assert.equal(resolveIsolated(profile.id).workerAccess, 'read-only');

  const [legacy] = JSON.parse(readFileSync(registry, 'utf8'));
  delete legacy.workerAccess;
  writeFileSync(registry, JSON.stringify([legacy]));
  assert.equal(listIsolated(projects)[0].workerAccess, 'read-only');
  assert.equal(resolveIsolated(profile.id).workerAccess, 'read-only');
  writeFileSync(registry, JSON.stringify([{ ...legacy, workerAccess: true }]));
  assert.throws(() => resolveIsolated(profile.id));
});

test('Reassignment replaces approval and clears MCP grants without re-importing credentials', async t => {
  const { projects, imports } = fixture(t);
  await saveIsolated(input, projects);
  const [old, next] = projects;
  const [{ id }] = listIsolated(projects);
  const local = resolveIsolated(id, old.path);
  const file = join(local.agent, 'mcp.json');
  writeFileSync(file, '{}');
  const [disconnected] = listIsolated([next]);
  assert.equal(disconnected.projectId, '');
  assert.ok(!JSON.stringify(disconnected).includes(old.path));
  await saveIsolated({ ...input, id, projectId: next.id, apiKey: '' }, [next]);
  assert.throws(() => resolveIsolated(id, old.path));
  assert.equal(resolveIsolated(id, next.path).provider, local.provider);
  assert.equal(imports.length, 1);
  assert.ok(!existsSync(file));
  writeFileSync(file, '{}');
  const changed = { ...input, id, projectId: next.id, baseUrl: 'http://127.0.0.1:8080/v1' };
  await assert.rejects(saveIsolated({ ...changed, apiKey: '' }, projects), /API key/);
  assert.equal(resolveIsolated(id).baseUrl, input.baseUrl);
  assert.ok(existsSync(file));
  await saveIsolated({ ...changed, apiKey: 'replacement' }, projects);
  assert.notEqual(resolveIsolated(id).provider, local.provider);
  assert.ok(!existsSync(file));
});

test('Invalid fields, ambiguous names and unknown IDs fail before credential import', async t => {
  const { projects, imports } = fixture(t);
  for (const baseUrl of ['http://example.invalid', 'https://user@example.invalid', 'https://example.invalid/?query', 'https://example.invalid/#hash', 'file:///private'])
    await assert.rejects(saveIsolated({ ...input, baseUrl }, projects));
  for (const patch of [{ model: '../escape' }, { model: 'bad model' }, { alias: '/invalid' }, { id: 'unknown' }, { apiKey: '' }, { projectId: 'missing' }])
    await assert.rejects(saveIsolated({ ...input, ...patch }, projects));
  for (const alias of ['exit', 'quit', 'queue', 'new', 'delete', 'clear', 'copy', 'model', 'login', 'isolated', 'restart', 'advisor', 'mcp'])
    await assert.rejects(saveIsolated({ ...input, alias }, projects), /reserved command alias/);
  await saveIsolated({ ...input, alias: 'shortcut' }, projects);
  await assert.rejects(saveIsolated({ ...input, name: 'EXAMPLE' }, projects));
  await assert.rejects(saveIsolated({ ...input, name: 'Other', alias: 'shortcut' }, projects));
  assert.equal(imports.length, 1);
});

test('No profile, registry or import under an approved folder or linked store', async t => {
  const { home, projects, registry, imports } = fixture(t);
  await assert.rejects(saveIsolated(input, [{ ...projects[0], path: home }]));
  assert.ok(!existsSync(dirname(registry)));
  symlinkSync(projects[0].path, dirname(registry), 'junction');
  await assert.rejects(saveIsolated(input, projects));
  assert.ok(!existsSync(registry));
  assert.equal(imports.length, 0);
});

test('Linked metadata, agent or invalid profile cannot redirect a private key', async t => {
  const { projects, registry, imports } = fixture(t);
  await saveIsolated(input, projects);
  const [{ id }] = listIsolated(projects);
  const { agent, omp } = resolveIsolated(id);
  const linkedExe = join(projects[0].path, 'linked-exe');
  linkSync(omp, linkedExe);
  await assert.rejects(saveIsolated({ ...input, id }, projects), /hard links/);
  rmSync(linkedExe);
  rmSync(agent, { recursive: true });
  symlinkSync(projects[0].path, agent, 'junction');
  await assert.rejects(saveIsolated({ ...input, id }, projects));
  assert.throws(() => resolveIsolated(id));
  const [entry] = JSON.parse(readFileSync(registry, 'utf8'));
  writeFileSync(registry, JSON.stringify([{ ...entry, profile: '../default' }]));
  assert.deepEqual(listIsolated(projects), []);
  linkSync(registry, join(projects[0].path, 'linked'));
  await assert.rejects(saveIsolated(input, projects));
  assert.equal(imports.length, 1);
});

test('Import failure leaks neither key nor local path and preserves the existing binding', async t => {
  const { projects, spawn } = fixture(t);
  await saveIsolated(input, projects);
  const [{ id }] = listIsolated(projects);
  const local = resolveIsolated(id);
  spawn.mock.mockImplementation(() => {
    throw new Error(input.apiKey + local.root);
  });
  await assert.rejects(saveIsolated({ ...input, id }, projects), { message: 'Could not update the private omp profile' });
  assert.deepEqual(resolveIsolated(id), local);
});
