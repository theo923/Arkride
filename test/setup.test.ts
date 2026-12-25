import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { findOmp, macPath } from '../src/main/omp.ts';
import { loginCommand, ompCommand, openTerminal, setupState, terminalScript } from '../src/main/setup.ts';

/** Replaces the environment for one test. */
function environment(t: TestContext, env: Record<string, string | undefined>) {
  const before = { ...process.env };
  const apply = (values: Record<string, string | undefined>) => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    for (const [key, value] of Object.entries(values)) if (value !== undefined) process.env[key] = value;
  };
  apply(env);
  t.after(() => apply(before));
}

async function folder(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'ark-setup-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 10 }));
  return path;
}

test('a missing omp asks for an install, and one installed while running is then found', async t => {
  const home = await folder(t);
  environment(t, { PATH: join(home, 'bin'), LOCALAPPDATA: join(home, 'local'), BUN_INSTALL: join(home, 'bun') });
  const models = () => assert.fail('omp must not be run');
  assert.equal(await setupState(findOmp('', 'win32'), models), 'install');
  assert.equal(await setupState(join(home, 'nowhere', 'omp.exe'), models), 'install');

  await mkdir(join(home, 'bun', 'bin'), { recursive: true });
  await writeFile(join(home, 'bun', 'bin', 'omp.exe'), '');
  assert.equal(findOmp('', 'win32'), join(home, 'bun', 'bin', 'omp.exe'));
  await mkdir(join(home, 'local', 'omp'), { recursive: true });
  await writeFile(join(home, 'local', 'omp', 'omp.exe'), '');
  assert.equal(findOmp('', 'win32'), join(home, 'local', 'omp', 'omp.exe'));
});

test('macOS looks for omp in PI_INSTALL_DIR, on PATH, then where bun and the installer put it', async t => {
  const home = await folder(t);
  const env = { PATH: join(home, 'path'), PI_INSTALL_DIR: join(home, 'chosen') };
  const find = () => findOmp('', 'darwin', env, home);
  const install = async (...parts: string[]) => {
    await mkdir(join(home, ...parts), { recursive: true });
    await writeFile(join(home, ...parts, 'omp'), '');
    return join(home, ...parts, 'omp');
  };

  // Each one installed outranks those before it.
  const expect = async (...parts: string[]) => {
    const installed = await install(...parts);
    assert.equal(find(), installed);
  };
  await expect('.local', 'bin');
  await expect('.bun', 'bin');
  await expect('path');
  await expect('chosen');
  assert.equal(findOmp('/set/omp', 'darwin', env, home), '/set/omp');
});

test('a macOS app gets the login shell PATH first, then the usual folders, each once', () => {
  const path = macPath({ PATH: '/usr/bin:/bin' }, '/Users/x', '/shell/bin:/usr/bin').split(':');
  assert.deepEqual(path.slice(0, 3), ['/shell/bin', '/usr/bin', '/bin']);
  assert.ok(path.includes('/opt/homebrew/bin') && path.includes(join('/Users/x', '.local', 'bin')));
  assert.equal(new Set(path).size, path.length);
});

test('the macOS terminal script runs the command and reports its end', { skip: process.platform === 'win32' && 'needs a Unix shell' }, async t => {
  const home = await folder(t);
  // A stand-in for omp in a folder that needs quoting; `login` arrives as its argument.
  const program = join(home, "O'Brien & co", 'omp');
  await mkdir(join(program, '..'));
  await writeFile(program, `#!/bin/sh\necho "$1" > "$(dirname "$0")/ran.txt"\n`, { mode: 0o755 });
  const marker = join(home, 'done');
  const script = join(home, 'run.command');
  await writeFile(script, terminalScript(loginCommand(program, 'darwin'), marker));
  // The input is the Return the script waits for before it ends; at end of input `read` would fail it.
  execFileSync('/bin/bash', [script], { env: { ...process.env, HOME: home }, input: '\n' });
  assert.equal((await readFile(join(program, '..', 'ran.txt'), 'utf8')).trim(), 'login');
  assert.ok(existsSync(marker));
});

test("a terminal command waits in omp's editor, with paths quoted for the shell", async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true }));

  const windows = ompCommand('C:\\omp.exe', 'settings', "C:\\it's here", folder, 'win32');
  assert.ok(windows.script.startsWith("Set-Location -LiteralPath 'C:\\it''s here'; & 'C:\\omp.exe' --no-session -e '"));
  assert.equal(windows.script.includes('"'), false);
  assert.equal(windows.closeOnExit, true);
  // Never an argument of omp's, which it would send to the model.
  assert.equal(windows.script.includes('/settings'), false);
  assert.match(await readFile(join(folder, 'open-settings.ts'), 'utf8'), /setEditorText\("\/settings"\)/);

  for (const platform of ['darwin', 'linux'] as const) {
    const login = ompCommand('/usr/bin/omp', 'login', "/it's here", folder, platform);
    assert.deepEqual(login, { script: "cd -- '/it'\\''s here' && '/usr/bin/omp' login", closeOnExit: false });
  }
});

test('only an omp without models asks for a provider', async () => {
  const state = (models: () => Promise<unknown[]>) => setupState(process.execPath, models);
  assert.equal(await state(async () => [{}]), 'ready');
  assert.equal(await state(async () => []), 'provider');
  assert.equal(await state(() => Promise.reject(new Error('omp exited (code 1): No default model selected. Use /login'))), 'provider');
  assert.equal(await state(() => Promise.reject(new Error('omp exited (code 1): Unable to connect'))), 'ready');
});

test('a setup command runs in a terminal of its own, and its closing is reported', { skip: process.platform !== 'win32' && 'Windows only', timeout: 30_000 }, async t => {
  const home = await folder(t);
  // A stand-in for omp.exe in a folder that needs quoting; `login` arrives as its argument.
  const program = join(home, "O'Brien & co", 'omp.cmd');
  await mkdir(join(program, '..'));
  await writeFile(program, `@echo %1> "${join(home, 'ran.txt')}"\r\n`);
  const closed = Promise.withResolvers<void>();
  openTerminal(`${loginCommand(program)}; exit`, () => closed.resolve());
  await closed.promise;
  assert.equal((await readFile(join(home, 'ran.txt'), 'utf8')).trim(), 'login');
});
