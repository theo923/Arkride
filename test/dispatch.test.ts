import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Dispatch } from '../src/main/dispatch.ts';
import { isolatedModel } from '../src/shared/isolated.ts';
import type { AgentSnapshot, AppSnapshot, Assignment, SessionInfo } from '../src/shared/types.ts';

const assignment: Assignment = { planner: { model: '', thinking: '' }, workers: [], approval: 'always-ask' };

async function setup(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-dispatch-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const app = { settings: { defaults: assignment }, projects: [{ id: 'p' }], sessions: [] } as unknown as AppSnapshot;
  const agents = new Map<string, AgentSnapshot[]>();
  const busy = new Set<string>();
  const started: { prompt: string; choice: Assignment }[] = [];
  function add(id: string) {
    const info: SessionInfo = {
      ...assignment,
      id,
      title: id,
      projectId: 'p',
      updatedAt: 10,
      status: 'idle',
      running: false,
      needsInput: false,
      hasCopy: false,
      hasChanges: false,
      finalizing: false,
      mergingFiles: false,
      inBatch: false,
    };
    app.sessions.push(info);
    const agent: AgentSnapshot = {
      meta: { id: 'main', kind: 'main', role: '', task: '', model: '', status: 'idle', activity: '', tokens: 10, cost: 0.25 },
      items: [{ kind: 'text', text: 'Finished', usage: { tokens: 10, cost: 0.25, ms: 100 } }],
    };
    agents.set(id, [agent]);
    return agent;
  }
  const host = {
    folder,
    app: () => app,
    busy: (id: string) => busy.has(id),
    live: (id: string) => agents.get(id),
    inspect: async (id: string) => agents.get(id)!,
    launch: async (_project: string, choice: Assignment, prompt: string, admit: () => void) => {
      admit();
      started.push({ prompt, choice });
      const id = `s${started.length}`;
      add(id);
      busy.add(id);
      return id;
    },
  };
  const engine = new Dispatch(host);
  return { engine, api: engine.handlers, host, agents, add, busy, started };
}

test('queue respects global pause, concurrency, stable priority and cancellation after restart', async t => {
  const { api, host, started, busy } = await setup(t);
  await api.dispatchPause(true);
  await api.dispatchConcurrency(2);
  for (const [name, priority] of [
    ['low', 0],
    ['first', 2],
    ['second', 2],
    ['next', 1],
  ] as const)
    await api.missionQueue('p', assignment, name, [], priority);
  const cancelled = await api.missionQueue('p', assignment, 'cancel', [], 2);
  await api.dispatchCancel(cancelled);
  const restored = new Dispatch(host);
  await restored.tick();
  assert.equal(started.length, 0);
  await restored.handlers.dispatchPause(false);
  await restored.tick();
  assert.deepEqual(
    started.map(task => task.prompt),
    ['first', 'second'],
  );
  busy.delete('s1');
  await restored.tick();
  assert.deepEqual(
    started.map(task => task.prompt),
    ['first', 'second', 'next'],
  );
  const jobs = (await restored.handlers.dispatchStatus('p')).jobs;
  assert.equal(jobs.find(job => job.session === 's1')?.status, 'completed');
  const restarted = new Dispatch(host);
  const recovered = await restarted.handlers.dispatchStatus('p');
  assert.equal(recovered.jobs.find(job => job.session === 's2')?.status, 'failed');
  assert.equal(recovered.jobs.find(job => job.id === cancelled)?.status, 'cancelled');
});

test('running prerequisites wait, partial and failed replies cannot unlock work, unrelated ready jobs proceed', async t => {
  const { api, engine, add, busy, started } = await setup(t);
  add('working');
  busy.add('working');
  add('partial').items = [{ kind: 'text', text: 'Stopped' }];
  add('failed').items.push({ kind: 'notice', level: 'error', text: 'Provider failed' });
  for (const id of ['working', 'partial', 'failed']) await api.missionQueue('p', assignment, id, [id], 2);
  await api.missionQueue('p', assignment, 'ready', [], 0);
  await engine.tick();
  assert.deepEqual(
    started.map(task => task.prompt),
    ['ready'],
  );
  const state = await api.dispatchStatus('p');
  assert.deepEqual(
    state.jobs.map(job => job.status),
    ['queued', 'failed', 'failed', 'running'],
  );
  busy.clear();
  await engine.tick();
  assert.equal(started[1]?.prompt, 'working');
});

test('recurrence coalesces missed intervals and overlapping runs; disabling removes pending work', async t => {
  const { host, api, started, busy } = await setup(t);
  const id = await api.dispatchSchedule('p', assignment, 'watch', 1, 10);
  const engine = new Dispatch(host);
  const { dispatchStatus, dispatchScheduleAction, dispatchPause } = engine.handlers;
  const due = (await dispatchStatus('p')).schedules[0]!.next;
  await engine.tick(due - 1);
  assert.equal(started.length, 0);
  await engine.tick(due + 30 * 60_000);
  assert.equal(started[0]?.choice.isolated, true);
  assert.equal((await dispatchStatus('p')).schedules[0]!.next, due + 40 * 60_000);
  await engine.tick(due + 40 * 60_000);
  busy.clear();
  await engine.tick(due + 41 * 60_000);
  await dispatchPause(true);
  await engine.tick(due + 50 * 60_000);
  await dispatchScheduleAction(id, 'disable');
  await dispatchPause(false);
  await engine.tick(due + 100 * 60_000);
  assert.deepEqual(
    started.map(task => task.prompt),
    ['watch'],
  );
  assert.deepEqual(
    (await dispatchStatus('p')).jobs.map(job => job.status),
    ['completed', 'cancelled'],
  );
  await dispatchScheduleAction(id, 'remove');
  assert.deepEqual((await new Dispatch(host).handlers.dispatchStatus('p')).schedules, []);
});

test('estimates include workers and block direct and deferred launches at the project limit', async t => {
  const { api, engine, add, agents, started } = await setup(t);
  const main = add('prior');
  agents.get('prior')!.push({ meta: { ...main.meta, id: 'worker', kind: 'omp', cost: 0.75 }, items: [] });
  await api.dispatchLimit('p', 1);
  await assert.rejects(api.missionStart('p', assignment, 'direct'), /limit reached/);
  await api.missionQueue('p', assignment, 'later', [], 1);
  await engine.tick();
  const status = await api.dispatchStatus('p');
  assert.equal(status.cost, 1);
  assert.match(status.jobs[0]!.reason!, /limit reached/);
  assert.equal(started.length, 0);
  await api.dispatchLimit('p', null);
  assert.equal(await api.missionStart('p', assignment, 'allowed'), 's1');
});

test('launch rechecks cost after isolation and validates untrusted queue inputs', async t => {
  const { api, host, add, started } = await setup(t);
  const main = add('existing');
  await api.dispatchLimit('p', 1);
  const launch = host.launch;
  host.launch = async (...args) => {
    main.meta.cost = 1;
    return launch(...args);
  };
  await assert.rejects(api.missionStart('p', { ...assignment, isolated: true }, 'work'), /limit reached/);
  await assert.rejects(api.missionQueue('p', { ...assignment, approval: 'yolo' }, 'work', [], 1), /access/);
  await assert.rejects(api.missionQueue('p', assignment, 'work', ['missing'], 1), /prerequisite/);
  await assert.rejects(api.missionQueue('p', assignment, 'work', [], 3), /priority/);
  await assert.rejects(api.dispatchSchedule('p', assignment, 'work', 1, 0), /interval/);
  await assert.rejects(api.dispatchLimit('p', NaN), /USD/);
  assert.equal(started.length, 0);
});

test('dispatch cannot start, queue or schedule isolated roles or commands', async t => {
  const { api, started } = await setup(t);
  const isolated = { model: isolatedModel('11111111-1111-4111-8111-111111111111'), thinking: '' };
  for (const choice of [
    { ...assignment, planner: isolated },
    { ...assignment, workers: [isolated] },
    { ...assignment, workers: [{ ...isolated, model: 'isolated/other' }] },
  ]) {
    await assert.rejects(api.missionStart('p', choice, 'work'), /model/);
    await assert.rejects(api.missionQueue('p', choice, 'work', [], 1), /model/);
    await assert.rejects(api.dispatchSchedule('p', choice, 'work', 1, 10), /model/);
  }
  await assert.rejects(api.missionQueue('p', assignment, '  /isolated work', [], 1), /isolated/);
  const { jobs, schedules } = await api.dispatchStatus('p');
  assert.deepEqual(jobs, []);
  assert.deepEqual(schedules, []);
  assert.deepEqual(started, []);
});

test('archiving stops future launches; forgetting removes project dispatch records', async t => {
  const { api, engine, host, started } = await setup(t);
  await api.missionQueue('p', assignment, 'once', [], 1);
  await api.dispatchSchedule('p', assignment, 'repeat', 1, 10);
  await api.dispatchLimit('p', 5);
  engine.leaveProject('p', false);
  const restored = new Dispatch(host);
  await restored.tick(Date.now() + 3600000);
  assert.equal(started.length, 0);
  const archived = await restored.handlers.dispatchStatus('p');
  assert.equal(archived.schedules[0]?.enabled, false);
  assert.equal(archived.jobs[0]?.status, 'cancelled');
  restored.leaveProject('p', true);
  const forgotten = await new Dispatch(host).handlers.dispatchStatus('p');
  assert.equal(forgotten.limit, undefined);
  assert.deepEqual(forgotten.jobs, []);
  assert.deepEqual(forgotten.schedules, []);
});
