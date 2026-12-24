/** Stopping while omp is still starting, and an omp whose output outlives it. */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { setImmediate as settled } from 'node:timers/promises';
import { OmpClient } from '../src/main/omp.ts';
import { Session, type SessionHost, startedWork } from '../src/main/session.ts';

/** A child process as Node runs one: `close` follows the exit once both outputs have closed. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null,
    pid: 4242,
    closed: false,
  });
  let open = 2;
  const maybeClose = () => {
    if (open || child.exitCode === null || child.closed) return;
    child.closed = true;
    child.emit('close', child.exitCode);
  };
  for (const stream of [child.stdout, child.stderr]) {
    stream.once('close', () => {
      open--;
      maybeClose();
    });
  }
  const exit = () => {
    child.exitCode = 0;
    child.emit('exit', 0);
    maybeClose();
  };
  return { child, exit };
}

function mockSpawn(t: TestContext, spawn: (command: string, args: string[]) => unknown) {
  t.mock.method(childProcess, 'spawn', spawn);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

/** An omp that was started: whether it has ended, and the commands it was sent. */
interface Omp {
  child: { closed: boolean; stdout: PassThrough };
  sent: string[];
}

async function setup(t: TestContext) {
  const omps: Omp[] = [];
  /** Run when omp is asked for this command, before it answers. */
  const on: Record<string, (() => void) | undefined> = {};
  mockSpawn(t, () => {
    const { child, exit } = fakeChild();
    const omp = { child, sent: [] as string[] };
    omps.push(omp);
    const emit = (frame: object) => child.stdout.write(`${JSON.stringify(frame)}\n`);
    createInterface(child.stdin).on('line', line => {
      const command = JSON.parse(line);
      omp.sent.push(command.type);
      on[command.type]?.();
      if (!child.stdin.writableEnded) emit({ type: 'response', id: command.id, success: true, data: {} });
    });
    child.stdin.on('finish', () => {
      child.stdout.end();
      child.stderr.end();
      child.stdout.resume();
      child.stderr.resume();
      exit();
    });
    setImmediate(() => emit({ type: 'ready' }));
    return child;
  });

  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  const host: SessionHost = {
    folder,
    omp: 'omp',
    settings: { maxWorkers: 2, webui: { model: 'm' } } as SessionHost['settings'],
    webui: null,
    quota: async () => ({ accounts: [] }),
    browserTool: async () => [],
    push: () => {},
    changed: () => {},
    commands: () => {},
    mcpChanged: () => {},
    attention: () => {},
    mergeTool: async () => '',
    isolate: async () => {},
    filesChanged: () => {},
  };
  const choice = { model: '', thinking: '' };
  const session = new Session({ id: 's', projectId: 'p', title: '', updatedAt: 0, planner: choice, workers: [], approval: 'yolo', assistants: [] }, folder, host);
  t.after(async () => {
    await session.stop();
    await rm(folder, { recursive: true, force: true, maxRetries: 10 });
  });
  const errors = async () => (await session.snapshot()).agents[0]!.items.filter(item => item.kind === 'notice' && item.level === 'error');
  return { session, omps, on, errors };
}

/** Every omp has exited but the last, which got the only prompt. */
function assertOnlyLastRuns(omps: Omp[]) {
  const last = omps.at(-1)!;
  for (const omp of omps.slice(0, -1)) {
    assert.equal(omp.child.closed, true);
    assert.equal(omp.sent.includes('prompt'), false);
  }
  assert.equal(last.child.closed, false);
  assert.equal(last.sent.filter(type => type === 'prompt').length, 1);
}

for (const how of ['abort', 'stop'] as const) {
  test(`${how} before omp is spawned: none is, and a later prompt starts one`, async t => {
    const { session, omps, errors } = await setup(t);
    const first = session.prompt('Go');
    await session[how]();
    await first;
    assert.equal(omps.length, 0);
    assert.equal(session.status, 'idle');
    await session.prompt('Again');
    assert.equal(omps.length, 1);
    assertOnlyLastRuns(omps);
    assert.deepEqual(await errors(), []);
  });

  test(`${how} between spawn and prompt: that omp gets no prompt and ends, and a later prompt starts another`, async t => {
    const { session, omps, on, errors } = await setup(t);
    let called: Promise<unknown> | undefined;
    on.set_host_tools = () => {
      on.set_host_tools = undefined;
      called = session[how]();
    };
    await session.prompt('Go');
    await called;
    if (how === 'stop') assert.equal(omps[0]!.child.closed, true);
    assert.equal(session.status, 'idle');
    await session.prompt('Again');
    assert.equal(omps.length, 2);
    assertOnlyLastRuns(omps);
    assert.deepEqual(await errors(), []);
  });
}

test('a prompt waiting for an idle omp to close can be aborted', async t => {
  const { session, omps, errors } = await setup(t);
  await session.prompt('Go');
  omps[0]!.child.stdout.write(`${JSON.stringify({ type: 'session_settled' })}\n`);
  await settled();
  session.reload(); // Nothing at work: this omp closes now.
  const waiting = session.prompt('Never sent');
  await session.abort();
  await waiting;
  assert.equal(session.status, 'idle');
  await session.stop();
  assert.equal(omps.length, 1);
  assert.equal(omps[0]!.child.closed, true);
  assert.equal(omps[0]!.sent.filter(type => type === 'prompt').length, 1);
  assert.deepEqual(await errors(), []);
});

test('a deleted session starts no omp', async t => {
  const { session, omps } = await setup(t);
  const first = session.prompt('Go');
  await session.delete();
  await first;
  await session.prompt('Again');
  assert.equal(omps.length, 0);
});

test('only work that began after the user agreed blocks an update', () => {
  const [running, idle, later] = [{ hasWork: true }, { hasWork: false }, { hasWork: true }];
  const agreed = new Set([running]);
  assert.deepEqual(startedWork([running, idle], agreed), []);
  idle.hasWork = true;
  assert.deepEqual(startedWork([running, idle, later], agreed), [idle, later]);
});

const client = (onExit: (error: Error) => void = () => {}) => new OmpClient({ omp: 'omp', cwd: tmpdir(), args: [], onFrame: () => {}, onExit });

test('stop ends although something else holds the output of the exited omp open', async t => {
  const { child, exit } = fakeChild();
  mockSpawn(t, () => child);
  const omp = client();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stopped = false;
  const stopping = omp.stop().then(() => (stopped = true));
  exit();
  assert.equal(child.closed, false);
  t.mock.timers.tick(1000);
  for (let turn = 0; turn < 5; turn++) await settled();
  assert.equal(stopped, true);
  await stopping;
});

test('omp is killed even when handling the lost connection throws', t => {
  const { child } = fakeChild();
  const killed: unknown[] = [];
  mockSpawn(t, (command, args) => (command === 'taskkill' ? killed.push(args) : child));
  t.mock.method(process, 'kill', (pid: number) => killed.push(pid));
  client(() => {
    throw new Error('disk full');
  });
  assert.throws(() => child.stdout.emit('data', Buffer.from('not json\n')), /disk full/);
  assert.equal(killed.length, 1);
});
