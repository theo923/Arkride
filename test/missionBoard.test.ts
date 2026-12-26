import assert from 'node:assert/strict';
import test from 'node:test';
import { boardTools, parseHandoff } from '../src/main/boardTools.ts';
import type { AgentSnapshot, AppSnapshot, SessionInfo } from '../src/shared/types.ts';

const task = { format: 'arkride-task-v1', task: 'Review login screen', context: 'Small viewport', unfinished: ['Check labels'], diff: '@@ -1 +1 @@\n-old\n+new' };
test('portable handoff keeps work and patch text but cannot supply a target, settings, credentials or malformed work', () => {
  assert.deepEqual(parseHandoff(JSON.stringify(task)), task);
  for (const fields of [
    { task: '' },
    { format: 'other' },
    { unfinished: [{}] },
    { context: 'api_key = example' },
    { diff: '+Authorization: Bearer example' },
    { folder: '../other' },
    { approval: 'yolo' },
    { task: 'a'.repeat(256000) },
  ])
    assert.throws(() => parseHandoff(JSON.stringify({ ...task, ...fields })));
  assert.throws(() => parseHandoff('{'), /JSON/);
});

const offline = { app: () => assert.fail('No sessions required'), history: async () => assert.fail('No history required') };
test('GitHub rejects malformed identifiers, branch options and unconfirmed creation without contacting gh', async () => {
  const calls: string[][] = [];
  const tools = boardTools(offline, async args => {
    calls.push(args);
    return 'created';
  });
  for (const repo of ['-r/name', 'owner/..', 'owner/repo/path', 'https://other/a/b', 'owner/repo?query', 'owner/repo;echo']) await assert.rejects(tools.boardGithub(repo, 12, 'issue'), /owner\/name/);
  for (const n of [0, -1, 1.5, Infinity]) await assert.rejects(tools.boardGithub('owner/repo', n, 'pr'), /number/);
  await assert.rejects(tools.boardCreatePr('owner/repo', 'main', 'feature', 'Title', '', false), /Confirm/);
  for (const head of ['--help', 'feat/../secret', 'test.lock', 'feat//new']) await assert.rejects(tools.boardCreatePr('owner/repo', 'main', head, 'Title', '', true), /branch/);
  assert.deepEqual(calls, []);
  assert.equal(await tools.boardCreatePr('owner/repo', 'main', 'topic/one', 'Title', 'one; two\n@file', true), 'created');
  assert.deepEqual(calls, [
    [
      'api',
      '--hostname',
      'github.com',
      '--method',
      'POST',
      'repos/owner/repo/pulls',
      '--raw-field',
      'head=topic/one',
      '--raw-field',
      'base=main',
      '--raw-field',
      'title=Title',
      '--raw-field',
      'body=one; two\n@file',
      '--jq',
      '.html_url',
    ],
  ]);
});

test('GitHub issue drafts retain body while PR results include checks and reviewer feedback', async () => {
  const tools = boardTools(offline, async args =>
    JSON.stringify({
      url: `https://github.com/me/repo/${args[0] === 'issue' ? 'issues' : 'pull'}/8`,
      title: 'Fix labels',
      body: 'Include button',
      state: 'OPEN',
      reviews: [{ author: { login: 'Reviewer' }, state: 'CHANGES_REQUESTED', body: 'Missing label' }],
      statusCheckRollup: [
        { name: 'lint', conclusion: 'FAILURE' },
        { context: 'docs', state: 'PENDING' },
      ],
    }),
  );
  assert.equal((await tools.boardGithub('me/repo', 8, 'issue')).body, 'Include button');
  const pr = await tools.boardGithub('me/repo', 8, 'pr');
  assert.deepEqual(pr.details, ['Review: No decision', 'Reviewer · CHANGES_REQUESTED\nMissing label', 'lint · FAILURE', 'docs · PENDING']);
});

test('search finds unfinished work and remote worker text across twenty sessions, even with a missing history', async () => {
  const sessions: SessionInfo[] = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    projectId: i % 2 ? 'a' : 'b',
    updatedAt: i,
    title: `Task ${i}`,
    status: 'idle',
    needsInput: false,
    running: false,
    hasCopy: false,
    hasChanges: false,
    finalizing: false,
    mergingFiles: false,
    inBatch: false,
    planner: { model: '', thinking: '' },
    workers: [],
    approval: 'always-ask',
  }));
  sessions[0].openItems = [{ kind: 'unfinished', text: 'Check Comet position', version: '1', id: 'x' }];
  const app = {
    sessions,
    projects: [
      { id: 'a', name: 'North', path: '' },
      { id: 'b', name: 'South', path: '' },
    ],
  } as AppSnapshot;
  const loaded: string[] = [];
  const tools = boardTools({
    app: () => app,
    async history(id): Promise<AgentSnapshot[]> {
      loaded.push(id);
      if (id === '1') throw new Error('Missing');
      return [
        {
          meta: { id: 'worker', kind: 'omp', role: 'Checking', task: '', model: '', status: 'idle', activity: '', tokens: 0, cost: 0 },
          items: [{ kind: 'text', text: id === '19' ? 'comet found' : 'clear' }],
        },
      ];
    },
  });
  const result = await tools.boardSearch(' COMET ');
  assert.equal(loaded.includes('0'), false);
  assert.deepEqual(result, {
    hits: [
      { id: '0', source: 'unfinished', excerpt: 'Check Comet position' },
      { id: '19', source: 'Checking', excerpt: 'comet found' },
    ],
    unavailable: ['1'],
  });
});
