import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { OrbitBridge } from '../src/main/orbitBridge.ts';
import { Dispatch } from '../src/main/dispatch.ts';
import { boardTools } from '../src/main/boardTools.ts';
import { LOCAL_COMMANDS } from '../src/shared/commands.ts';
import type { AgentMeta, AgentSnapshot, AppSnapshot, CommandInfo, Item, SessionInfo, SessionSnapshot, UiRequest } from '../src/shared/types.ts';

const meta = (id: string, extra: Partial<AgentMeta> = {}): AgentMeta => ({
  id,
  kind: id === 'main' ? 'main' : 'omp',
  role: '',
  task: '',
  model: 'demo/large',
  status: 'idle',
  activity: '',
  tokens: 0,
  cost: 0,
  ...extra,
});
const assignment = { planner: { model: 'demo/large', thinking: 'high' }, workers: [{ model: 'demo/small', thinking: '' }], approval: 'yolo' as const };
const info = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  ...assignment,
  id,
  projectId: 'p1',
  title: 'Fix search',
  updatedAt: 1,
  status: 'idle',
  needsInput: false,
  running: false,
  hasCopy: false,
  hasChanges: false,
  finalizing: false,
  mergingFiles: false,
  inBatch: false,
  ...extra,
});
const texts = (count: number): Item[] => Array.from({ length: count }, (_, at) => ({ kind: 'text', text: `Item ${at}` }));
const command = (name: string, source: string): CommandInfo => ({ name, source, worker: false });
const png = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };

/** Any answer, with what the tests read of it. */
interface Reply {
  revision: string;
  base?: string;
  unchanged?: boolean;
  agent: string;
  agents: AgentMeta[];
  start: number;
  total: number;
  items: [number, Item][];
  requests: UiRequest[];
  progress: Record<string, number>;
  result?: unknown;
  job?: string;
  error?: string;
}

async function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'arkride-orbit-'));
  const calls: unknown[][] = [];
  const app: AppSnapshot = {
    projects: [
      { id: 'p1', name: 'demo', path: 'C:\\secret\\demo' },
      { id: 'p2', name: 'other', path: 'C:\\secret\\other' },
    ],
    sessions: [info('s1'), info('s2'), info('s3', { projectId: 'p2' })],
    finalizingProjects: [],
    settings: {
      ompPath: 'C:\\secret\\omp.exe',
      maxWorkers: 'auto',
      defaults: assignment,
      webui: { url: 'https://secret.test', model: '', toolIds: [], knowledgeIds: [], webSearch: false, approval: 'ask' },
      workerTokenCheck: 0,
      progressReportMinutes: 0,
      showProgressBars: true,
      desktopNotifications: true,
    },
    hasWebuiKey: false,
    webuiKeyUnreadable: false,
  };
  const main: AgentSnapshot = { meta: meta('main'), items: [], reports: [] };
  const view: SessionSnapshot = { id: 's1', agents: [main], todos: [], requests: [], queued: [], removed: [], git: null };
  /** What a handler answers; none answers undefined. */
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    commands: () => [command('tidy', 'skill'), command('compact', 'builtin'), ...LOCAL_COMMANDS],
  };
  const handOffs: (() => void)[] = [];
  const unused = () => assert.fail('Not for these routes');
  const bridge = new OrbitBridge(
    folder,
    {
      workspace: () => app,
      call: async (method, args) => {
        if (method !== 'commands') calls.push([method, ...args]);
        return answers[method]?.(...args);
      },
      snapshot: async id => ({ ...view, id }),
      sessions: () => [],
      prompt: unused,
      abort: unused,
      answer: unused,
      models: unused,
      setModel: unused,
      skills: unused,
    },
    () => new Promise<void>(resolve => handOffs.push(resolve)),
  );
  t.after(() => {
    bridge.stop();
    rmSync(folder, { recursive: true, force: true });
  });
  await bridge.start();
  const { port, token } = JSON.parse(readFileSync(join(folder, 'orbit.json'), 'utf8')) as { port: number; token: string };
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
  const ask = async (path: string, body: unknown = {}) => (await (await post(path, body)).json()) as Reply;
  const act = (op: string, fields: object = {}) => ask('/do', { op, ...fields });
  /** The action was refused with this message, before any handler. */
  const refused = async (op: string, fields: object, reason: RegExp) => {
    const before = calls.length;
    const response = await post('/do', { op, ...fields });
    assert.equal(response.status, 400, `${op} ${JSON.stringify(fields)}`);
    assert.match(((await response.json()) as Reply).error!, reason);
    assert.equal(calls.length, before);
  };
  return { folder, app, main, view, calls, answers, handOffs, post, ask, act, refused };
}

test('the workspace routes refuse what the others refuse, and only actions may be large', async t => {
  const { post, calls } = await fixture(t);
  for (const path of ['/workspace', '/session', '/do']) {
    const body = { op: 'abort', id: 's1' };
    assert.equal((await post(path, body, { authorization: 'Bearer nope' })).status, 404);
    assert.equal((await post(path, body, { origin: 'https://example.test' })).status, 404);
    assert.equal((await post(path, null)).status, 400);
  }
  assert.deepEqual(calls, []);
  assert.equal((await post('/nothing')).status, 404);
  assert.equal((await post('/session', { id: 'gone' })).status, 404);
  assert.equal((await post('/do', { op: 'abort', id: 'gone' })).status, 404);
  const pad = 'x'.repeat(70_000);
  assert.equal((await post('/session', { id: 's1', pad })).status, 400);
  assert.equal((await post('/do', { op: 'abort', id: 's1', pad })).status, 200);
});

test('the workspace names projects without folders or settings, and is sent again only once it changed', async t => {
  const { app, main, ask } = await fixture(t);
  app.sessions[0]!.running = true;
  main.meta = meta('main', { progressPercent: 40 });
  const first = await ask('/workspace');
  const { revision, ...content } = first;
  assert.deepEqual(content, {
    missions: true,
    projects: [
      { id: 'p1', name: 'demo' },
      { id: 'p2', name: 'other' },
    ],
    sessions: JSON.parse(JSON.stringify(app.sessions)) as unknown,
    finalizingProjects: [],
    defaults: assignment,
    maxWorkers: 'auto',
    showProgressBars: true,
    progress: { s1: 40 },
  });
  assert.doesNotMatch(JSON.stringify(first), /secret/);
  assert.deepEqual(await ask('/workspace', { since: revision }), { revision, unchanged: true });
  main.meta = meta('main', { progressPercent: 50 });
  assert.deepEqual((await ask('/workspace', { since: revision })).progress, { s1: 50 });
});

test('a session shows its latest items, shortened, and then only what changed', async t => {
  const { main, view, ask } = await fixture(t);
  const long = 'x'.repeat(20_000);
  main.items = [
    ...texts(119),
    { kind: 'user', text: long, from: 'you', images: ['data', 'data'] },
    { kind: 'tool', callId: 'c1', name: 'write', args: { path: 'a', edits: [{ text: long }] }, status: 'done', output: long, diff: long },
  ];
  view.requests = [{ id: 'q', method: 'form', html: '<form>' }];
  const first = await ask('/session', { id: 's1' });
  assert.deepEqual([first.base, first.start, first.total, first.items.length, first.items[0]![0]], [undefined, 1, 121, 120, 1]);
  assert.deepEqual(first.requests, [{ id: 'q', method: 'form' }]);
  const short = `${long.slice(0, 16_000)}\n…`;
  assert.deepEqual(first.items.at(-2), [119, { kind: 'user', text: short, from: 'you', images: ['', ''] }]);
  assert.deepEqual(first.items.at(-1), [
    120,
    { kind: 'tool', callId: 'c1', name: 'write', args: { path: 'a', edits: [{ text: `${long.slice(0, 2000)}\n…` }] }, status: 'done', output: short, diff: short },
  ]);
  assert.deepEqual(await ask('/session', { id: 's1', since: first.revision }), { revision: first.revision, unchanged: true });

  main.items = main.items.with(50, { kind: 'text', text: 'Changed' }).concat({ kind: 'text', text: 'New' });
  const second = await ask('/session', { id: 's1', since: first.revision });
  assert.deepEqual([second.base, second.start, second.total], [first.revision, 2, 122]);
  assert.deepEqual(second.items, [
    [50, { kind: 'text', text: 'Changed' }],
    [121, { kind: 'text', text: 'New' }],
  ]);
  // Another session, or a revision Arkride does not know, starts over.
  for (const body of [
    { id: 's2', since: second.revision },
    { id: 's1', since: 'unknown' },
  ]) {
    const whole = await ask('/session', body);
    assert.deepEqual([whole.base, whole.items.length], [undefined, 120]);
  }
});

test('a rewound conversation sends again what took the place of removed items', async t => {
  const { main, ask } = await fixture(t);
  main.items = texts(130);
  const long = await ask('/session', { id: 's1' });
  main.items = main.items.slice(0, 20);
  const short = await ask('/session', { id: 's1', since: long.revision });
  // The phone held only 10 to 129.
  assert.deepEqual([short.base, short.start, short.total], [long.revision, 0, 20]);
  assert.deepEqual(
    short.items.map(([at]) => at),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
});

test('a worker is shown when asked for, and the orchestrator when it is gone', async t => {
  const { main, view, ask } = await fixture(t);
  main.items = texts(2);
  view.agents.push({ meta: meta('w1'), items: texts(3) }, { meta: meta('w2'), items: texts(4) });
  view.removed = ['w2'];
  const orchestrator = await ask('/session', { id: 's1' });
  assert.deepEqual(
    orchestrator.agents.map(({ id }) => id),
    ['main', 'w1'],
  );
  const worker = await ask('/session', { id: 's1', agent: 'w1', since: orchestrator.revision });
  assert.deepEqual([worker.agent, worker.base, worker.items.length], ['w1', undefined, 3]);
  for (const agent of ['w2', 'nobody']) assert.deepEqual([(await ask('/session', { id: 's1', agent })).agent], ['main']);
});

test('each action reaches its handler with checked arguments', async t => {
  const { view, calls, answers, act } = await fixture(t);
  view.agents.push({ meta: meta('w1'), items: [{ kind: 'tool', callId: 'c1', name: 'send', args: {}, status: 'pending', output: '' }] });
  view.requests = [{ id: 'q', method: 'select', options: ['A', 'B'] }];
  const queued = { text: 'Later', queue: 'followUp' };
  const planner = { model: 'demo/large', thinking: 'high' };
  const workers = [{ model: 'demo/small', thinking: '' }];
  const reviewed = ['s1/v1'];
  const cases: [op: string, fields: object, ...call: unknown[]][] = [
    ['prompt', { text: ' Hello ', images: [png], queue: true }, 'prompt', 's1', 'Hello', [png], true],
    ['prompt', { text: '/queue Later' }, 'prompt', 's1', 'Later', [], true],
    ['prompt', { text: '/tidy up' }, 'prompt', 's1', '/tidy up', [], false],
    ['abort', {}, 'abort', 's1'],
    ['answer', { request: 'q', answer: { value: 'B', more: 1 } }, 'answer', 's1', 'q', { value: 'B' }],
    ['messageWorker', { agent: 'w1', text: 'Go on' }, 'messageWorker', 's1', 'w1', 'Go on', [], false],
    ['stopWorker', { agent: 'w1' }, 'stopWorker', 's1', 'w1'],
    ['removeWorker', { agent: 'w1' }, 'removeWorker', 's1', 'w1'],
    ['switchWorkerModel', { agent: 'w1', model: 'demo/small' }, 'switchWorkerModel', 's1', 'w1', 'demo/small'],
    ['decide', { agent: 'w1', callId: 'c1', approve: false }, 'decide', 's1', 'w1', 'c1', false],
    ['assign', { planner, workers, workersOff: true }, 'assign', 's1', planner, workers, true],
    ['setAdvisor', { on: true }, 'setAdvisor', 's1', true],
    ['chooseItem', { item: 'v1', action: 'draft' }, 'chooseItem', 's1', 'v1', 'draft'],
    ['closeItem', { version: 'v1', resolved: true }, 'closeItem', 's1', 'v1', true],
    ['removeSession', {}, 'removeSession', 's1'],
    ['forkSession', {}, 'forkSession', 's1'],
    ['workspaceReview', {}, 'workspaceReview', 's1'],
    ['workspaceFinalize', { revision: 'r1', reviewed }, 'workspaceFinalize', 's1', 'r1', reviewed],
    ['workspaceUpdate', {}, 'workspaceUpdate', 's1'],
    ['projectFinalize', { projectId: 'p1', sessionIds: ['s1', 's2'], reviewed }, 'projectFinalize', 'p1', ['s1', 's2'], reviewed],
    ['mergeSession', { projectId: 'p1', sessionIds: ['s1', 's2'] }, 'mergeSession', 'p1', ['s1', 's2'], []],
    ['createSession', { projectId: 'p1', assignment, prompt: 'Start', images: [png] }, 'createSession', 'p1', { ...assignment, workersOff: undefined, isolated: undefined }, 'Start', [png]],
  ];
  for (const [op, fields, ...expected] of cases) {
    calls.length = 0;
    assert.deepEqual(await act(op, { id: 's1', ...fields }), { result: null }, op);
    assert.deepEqual(calls, [expected]);
  }
  answers.unqueue = () => ({ removed: true });
  for (const agent of [null, 'w1']) {
    calls.length = 0;
    assert.deepEqual(await act('unqueue', { id: 's1', agent, message: queued }), { result: null });
    assert.deepEqual(calls, [['unqueue', 's1', agent, queued]]);
  }
});

test('phone actions share desktop dispatch state and enforce the managed launch limit', async t => {
  const { folder, app, act, answers, main } = await fixture(t);
  main.meta.cost = 1;
  const host = {
    folder,
    app: () => app,
    inspect: async () => [main],
    live: () => [main],
    busy: () => false,
    launch: async () => assert.fail('No managed launch permitted'),
  };
  const dispatcher = new Dispatch(host);
  Object.assign(answers, dispatcher.handlers, boardTools({ app: () => app, history: async () => [main] }));
  const send = (method: string, ...args: unknown[]) => act('mission', { method, args });
  const isolated = { ...assignment, approval: 'always-ask', isolated: true };
  assert.deepEqual(await send('dispatchPause', true), { result: null });
  assert.deepEqual(await send('dispatchLimit', 'p1', 2), { result: null });
  assert.match((await send('missionStart', 'p1', isolated, 'Review')).error!, /limit reached/);
  const { result: id } = await send('missionQueue', 'p1', isolated, 'Review', ['s2'], 1);
  assert.equal(typeof id, 'string');
  const desktop = new Dispatch(host);
  const state = await desktop.handlers.dispatchStatus('p1');
  assert.equal(state.cost, 2);
  assert.equal(state.paused, true);
  assert.equal(state.jobs[0]?.id, id);
  await desktop.handlers.dispatchPause(false);
  await desktop.tick();
  assert.equal((await desktop.handlers.dispatchStatus('p1')).jobs[0]?.status, 'failed');
  assert.match((await send('boardHandoff', '{"settings":{}}')).error!, /Mission request failed/);
  const search = await send('boardSearch', 'Fix search');
  assert.deepEqual(search.result, { hits: app.sessions.map(session => ({ id: session.id, source: 'Title', excerpt: 'Fix search' })), unavailable: [] });
});

test('mission requests reach only checked board and dispatch methods, preserving ids and priority', async t => {
  const { act, calls, answers } = await fixture(t);
  const id = '12345678-1234-1234-1234-123456789abc';
  const isolated = { ...assignment, approval: 'always-ask', isolated: true, workersOff: false };
  const handoff = { format: 'arkride-task-v1', task: 'Review', context: 'Fix search', unfinished: ['test'], diff: '' };
  const url = 'https://github.com/owner/project/pull/9';
  const github = { title: 'Check', body: 'https://example.org', state: 'OPEN', url, details: ['Passed'] };
  const cases: [string, unknown[], unknown][] = [
    ['boardHandoff', [JSON.stringify(handoff)], handoff],
    ['boardGithub', ['owner/project', 9, 'pr'], github],
    ['boardCreatePr', ['owner/project', 'main', 'feature/test', 'Title', '', true], url],
    ['missionStart', ['p1', isolated, 'Start'], 's9'],
    ['missionQueue', ['p1', isolated, 'Next', ['s1', 's2'], 2], id],
    ['dispatchSchedule', ['p1', isolated, 'Repeat', 0, 60], id],
    ['dispatchScheduleAction', [id, 'disable'], null],
    ['dispatchPause', [true], null],
    ['dispatchConcurrency', [3], null],
    ['dispatchLimit', ['p1', 2.5], null],
    ['dispatchLimit', ['p1', null], null],
    ['dispatchCancel', [id], null],
  ];
  for (const [method, args, result] of cases) {
    answers[method] = () => result;
    assert.deepEqual(await act('mission', { method, args }), { result }, method);
    assert.deepEqual(calls.pop(), [method, ...args]);
  }
});

test('mission previews and checkpoint reviews do not reveal desktop commands, folders or diagnostics', async t => {
  const { act, calls, answers } = await fixture(t);
  const mission = (method: string, ...args: unknown[]) => act('mission', { method, args: ['s1', ...args] });
  const entry = { id: '12345678-1234-1234-1234-123456789abc', name: 'Before', at: 42, count: 2 };
  const revision = 'a'.repeat(64);
  const comparison = { revision, files: [{ path: 'src/app.ts', action: 'Replace', from: 10, to: 12 }] };
  const privateFields = { cwd: 'C:\\secret\\copy', command: 'local command', log: 'secret', settings: { password: 'secret' } };
  answers.checkpointList = () => ({ ...privateFields, entries: [{ ...entry, ...privateFields }] });
  answers.checkpointSave = answers.checkpointRestore = () => ({ ...entry, ...privateFields });
  answers.checkpointCompare = () => ({ ...comparison, ...privateFields });
  assert.deepEqual(await mission('checkpointList'), { result: { entries: [entry] } });
  assert.deepEqual(await mission('checkpointSave', 'Before'), { result: entry });
  assert.deepEqual(await mission('checkpointCompare', entry.id), { result: comparison });
  assert.deepEqual(await mission('checkpointRestore', entry.id, revision, ['src/app.ts']), { result: entry });
  assert.deepEqual(calls.pop(), ['checkpointRestore', 's1', entry.id, revision, ['src/app.ts']]);
  for (const method of ['previewStart', 'previewStatus', 'previewStop']) {
    answers[method] = () => ({ ...privateFields, url: 'http://127.0.0.1:51234/', running: true, state: 'Ready' });
    assert.deepEqual(await mission(method), { result: { port: 51234, running: true, state: 'Ready' } });
    assert.deepEqual(calls.pop(), [method, 's1']);
  }
  answers.previewStatus = () => null;
  assert.deepEqual(await mission('previewStatus'), { result: null });
  answers.previewStart = () => {
    throw new Error(privateFields.cwd);
  };
  answers.previewStop = () => ({ ...privateFields, url: 'http://example.net:51234/', running: true, state: 'Ready' });
  for (const method of ['previewStart', 'previewStop']) assert.match((await mission(method)).error!, /^Mission request failed\.[^\\]*$/);
});

test('mission search and digest project only the fields shown on the phone', async t => {
  const { act, answers } = await fixture(t);
  const secret = 'C:\\secret\\copy';
  answers.boardSearch = () => ({
    hits: [
      { id: 's1', source: 'Title', excerpt: 'Safe', cwd: secret },
      { id: 's2', source: 'Transcript', excerpt: secret },
    ],
    unavailable: [],
    settings: secret,
  });
  assert.deepEqual((await act('mission', { method: 'boardSearch', args: ['search'] })).result, {
    hits: [
      { id: 's1', source: 'Title', excerpt: 'Safe' },
      { id: 's2', source: 'Transcript', excerpt: '[Private text hidden]' },
    ],
    unavailable: [],
  });
  const job = { id: 'q', prompt: 'Review', priority: 1, after: [], status: 'failed', at: 1 };
  const session = { id: 's1', title: 'Work', at: 3, busy: false, completed: true, result: 'All done' };
  const metrics = { cost: 3, unknown: 0, running: 1, paused: false, concurrency: 1, limit: 4 };
  answers.dispatchStatus = () => ({ ...metrics, settings: secret, jobs: [{ ...job, reason: 'token=private', assignment: secret }], schedules: [], sessions: [{ ...session, cwd: secret }] });
  assert.deepEqual((await act('mission', { method: 'dispatchStatus', args: ['p1'] })).result, { ...metrics, jobs: [{ ...job, reason: '[Private text hidden]' }], schedules: [], sessions: [session] });
});

test('mission rejects untrusted methods, unsafe assignments, malformed actions and path escapes before dispatch', async t => {
  const { refused } = await fixture(t);
  const isolated = { ...assignment, approval: 'always-ask', isolated: true };
  const key = '12345678-1234-1234-1234-123456789abc';
  const bad: [string, unknown][] = [
    ['settings', []],
    ['constructor', []],
    ['terminal', ['cmd']],
    ['saveSettings', [{}]],
    ['snapshot', []],
    ['boardSearch', 'not positional'],
    ['boardGithub', ['--hostname', 1, 'pr']],
    ['boardCreatePr', ['owner/repo', 'main', 'work', 'PR', 'body', false]],
    ['boardCreatePr', ['owner/repo', 'main', '--cmd', 'PR', 'body', true]],
    ['missionStart', ['p1', assignment, 'Start']],
    ['missionStart', ['p1', { ...isolated, approval: 'yolo' }, 'Start']],
    ['missionStart', ['p1', isolated, '/terminal']],
    ['missionQueue', ['p1', isolated, 'Task', ['s3'], 2]],
    ['missionQueue', ['p1', isolated, 'Task', [], 3]],
    ['dispatchSchedule', ['p1', isolated, 'Task', 1, 0]],
    ['dispatchStatus', ['gone']],
    ['dispatchPause', ['false']],
    ['dispatchLimit', ['p1', -1]],
    ['dispatchConcurrency', [9]],
    ['dispatchScheduleAction', [key, 'delete']],
    ['dispatchCancel', ['../file']],
    ['checkpointRestore', ['s1', key, 'a'.repeat(64), ['../other']]],
    ['checkpointRestore', ['s1', key, 'a'.repeat(64), ['.git/config']]],
    ['checkpointCompare', ['s1', '../object']],
    ['previewStart', ['s1', 'npm run arbitrary']],
    ['previewStatus', ['gone']],
    ['previewStop', []],
  ];
  for (const [method, args] of bad) await refused('mission', { method, args }, /Mission request failed/);
});

test('actions answer with what their handlers return, without account identities', async t => {
  const { answers, act, refused, calls } = await fixture(t);
  answers.unqueue = () => ({ removed: false });
  assert.match((await act('unqueue', { id: 's1', agent: null, message: { text: 'x', queue: 'steering' } })).error!, /no longer waiting/);
  answers.createSession = () => 's9';
  assert.deepEqual(await act('createSession', { projectId: 'p1', assignment, prompt: 'Start' }), { result: 's9' });
  answers.workspaceDiff = () => 'd'.repeat(200_001);
  assert.deepEqual(await act('workspaceDiff', { id: 's1', path: 'src/a.ts' }), { result: `${'d'.repeat(200_000)}\n…` });
  answers.models = () => ({ models: [{ id: 'demo/large' }], error: 'C:\\secret' });
  assert.deepEqual(await act('models'), { result: [{ id: 'demo/large' }] });
  assert.deepEqual(
    ((await act('commands', { projectId: 'p1' })).result as CommandInfo[]).map(({ name }) => name),
    ['tidy', 'compact'],
  );

  const account = (provider: string, name: string) => ({
    id: `${provider}:${name}@secret.test`,
    provider,
    plan: 'max',
    email: `${name}@secret.test`,
    identity: { email: `${name}@secret.test`, accountId: 'secret' },
    key: 'secret',
    windows: [{ id: '5h', label: '5h', left: 0.5 }],
    fetchedAt: 1,
  });
  answers.quota = () => ({ accounts: [account('a', 'x'), account('b', 'x'), account('a', 'y')], error: 'Command failed: C:\\secret\\omp.exe usage --json' });
  const { result } = (await act('quota')) as { result: { accounts: { provider: string; n: number }[]; error?: string } };
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.ok(result.error);
  assert.deepEqual(result.accounts[2], { provider: 'a', plan: 'max', n: 2, windows: [{ id: '5h', label: '5h', left: 0.5 }], fetchedAt: 1 });

  calls.length = 0;
  answers.abort = () => {
    throw new Error('Merging files');
  };
  assert.deepEqual(await act('abort', { id: 's1' }), { error: 'Merging files' });
  await refused('nothing', {}, /Unknown action/);
});

test('refuses other handlers, wrong fields and commands that belong to the computer', async t => {
  const { view, refused, act, calls } = await fixture(t);
  view.agents.push({ meta: meta('w1'), items: [] }, { meta: meta('w2'), items: [] }, { meta: meta('web', { kind: 'webui', status: 'running' }), items: [] });
  view.removed = ['w2'];
  const id = 's1';
  for (const op of ['saveSettings', 'addProject', 'quit', 'openSession', 'constructor', '__proto__', 'toString']) await refused(op, { id }, /Unknown action/);
  await refused('prompt', { id, text: ' ' }, /Write a message/);
  await refused('prompt', { id, text: 'x'.repeat(60_001) }, /too long/);
  await refused('prompt', { id, text: 1 }, /Invalid text/);
  await refused('prompt', { id, text: 'x', queue: 'yes' }, /Invalid queue/);
  await refused('prompt', { id, text: '/new' }, /only works in Arkride/);
  await refused('prompt', { id, text: '/login' }, /terminal/);
  await refused('prompt', { id, text: '/tree' }, /no session tree/);
  await refused('prompt', { id, text: '/queue' }, /after \/queue/);
  await refused('prompt', { id, text: '/queue /login' }, /can't be queued/);
  await refused('prompt', { id, text: '/compact', images: [png] }, /cannot carry pictures/);
  await refused('messageWorker', { id, agent: 'w1', text: '/quit' }, /only works in Arkride/);
  await refused('messageWorker', { id, agent: 'web', text: 'Hi' }, /still answering/);
  for (const images of ['x', [png, png, png, png, png], [{ ...png, mimeType: 'image/svg+xml' }], [{ ...png, data: '<svg>' }], [null]])
    await refused('prompt', { id, text: 'x', images }, /Invalid images/);
  for (const agent of ['w2', 'main', 'nobody']) await refused('stopWorker', { id, agent }, /no longer exists/);
  await refused('decide', { id, agent: 'w1', callId: 'c1', approve: true }, /no longer waits/);
  await refused('switchWorkerModel', { id, agent: 'w1', model: '--flag' }, /Invalid model/);
  await refused('chooseItem', { id, item: 'v1', action: 'drop' }, /Invalid action/);
  await refused('closeItem', { id, version: 'v1' }, /Invalid resolved/);
  await refused('workspaceFinalize', { id }, /Invalid revision/);
  await refused('workspaceFinalize', { id, revision: 'r', reviewed: [1] }, /Invalid reviewed/);
  for (const path of ['C:\\secret', '/etc/passwd', '../x', 'a\\..\\..\\x']) await refused('workspaceDiff', { id, path }, /Invalid path/);
  await refused('assign', { id, planner: assignment.planner, workers: [{ model: '', thinking: '' }] }, /Invalid workers/);
  const create = { projectId: 'p1', assignment, prompt: 'Start' };
  await refused('createSession', { ...create, projectId: 'gone' }, /project no longer exists/);
  await refused('createSession', { ...create, assignment: { ...assignment, approval: 'none' } }, /Invalid approval/);
  await refused('createSession', { ...create, assignment: undefined }, /Invalid assignment/);
  await refused('createSession', { ...create, prompt: '/queue Later' }, /no session yet/);
  await refused('mergeSession', { projectId: 'p1', sessionIds: ['s1', 's3'] }, /session no longer exists/);
  await refused('projectFinalize', { projectId: 'p1', sessionIds: [] }, /Invalid sessionIds/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await act('createSession', create), { result: null });
});

test('answers only a pending question the phone may answer, with one of its choices', async t => {
  const { view, calls, act, refused } = await fixture(t);
  view.requests = [
    { id: 'select', method: 'select', options: ['A'] },
    { id: 'confirm', method: 'confirm' },
    { id: 'input', method: 'input' },
    { id: 'secret', method: 'input', secret: true },
    { id: 'form', method: 'form' },
  ];
  const send = (request: string, answer: unknown) => ({ id: 's1', request, answer });
  await refused('answer', send('gone', { value: 'A' }), /question changed/);
  await refused('answer', send('secret', { value: 'x' }), /on the computer/);
  await refused('answer', send('form', { cancelled: true }), /on the computer/);
  for (const [request, answer] of [
    ['select', { value: 'B' }],
    ['select', { confirmed: true }],
    ['confirm', { value: 'Yes' }],
    ['confirm', { confirmed: 'yes' }],
    ['input', { value: 1 }],
    ['input', { cancelled: false }],
    ['input', null],
  ] as const)
    await refused('answer', send(request, answer), /Invalid answer/);
  await act('answer', send('confirm', { confirmed: false }));
  await act('answer', send('input', { value: '' }));
  await act('answer', send('select', { cancelled: true }));
  assert.deepEqual(calls, [
    ['answer', 's1', 'confirm', { confirmed: false }],
    ['answer', 's1', 'input', { value: '' }],
    ['answer', 's1', 'select', { cancelled: true }],
  ]);
});

test('a slow action is handed off as a job that is asked about until it ends', async t => {
  const { answers, handOffs, act, refused } = await fixture(t);
  /** Runs the action until it is handed off, and gives what ends it. */
  const start = async () => {
    const work = Promise.withResolvers<string>();
    const called = Promise.withResolvers<void>();
    answers.forkSession = () => {
      called.resolve();
      return work.promise;
    };
    const reply = act('forkSession', { id: 's1' });
    await called.promise;
    handOffs.shift()!();
    const { job } = await reply;
    assert.ok(job);
    return { job, work };
  };
  const good = await start();
  const asked = act('job', { job: good.job });
  good.work.resolve('s9');
  assert.deepEqual(await asked, { result: 's9' });
  // Asked again when an answer was lost on the way.
  assert.deepEqual(await act('job', { job: good.job }), { result: 's9' });

  handOffs.length = 0;
  // Failing while nobody asks must not end Arkride: here an unhandled rejection fails the test.
  const bad = await start();
  bad.work.reject(new Error('Conflict'));
  await new Promise(setImmediate);
  assert.deepEqual(await act('job', { job: bad.job }), { error: 'Conflict' });
  await refused('job', { job: 'unknown' }, /no longer knows/);
});
