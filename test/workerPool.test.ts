import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { clampWorkers, workerCap } from '../src/shared/limits.ts';
import { orchestratorPrompt, relayPrompt } from '../src/main/prompt.ts';
import { workerPoolArgs } from '../src/main/workerPool.ts';
import { migrateWorkers } from '../src/main/migrate.ts';
import { loadHistory } from '../src/main/history.ts';
import { findOmp } from '../src/main/omp.ts';
import { Session, type SessionHost } from '../src/main/session.ts';

const omp = findOmp('');

test('a saved single worker choice becomes a list, and omp default an empty one', () => {
  const chosen = { model: 'a/b', thinking: 'high' };
  const load = (worker: typeof chosen) => {
    const saved = { planner: chosen, worker, approval: 'yolo' } as unknown as Parameters<typeof migrateWorkers>[0];
    migrateWorkers(saved);
    migrateWorkers(saved);
    return saved;
  };
  assert.deepEqual(load(chosen), { planner: chosen, workers: [chosen], approval: 'yolo' });
  assert.deepEqual(load({ model: '', thinking: '' }), { planner: chosen, workers: [], approval: 'yolo' });
});

test('with several worker models each task runs on the one the orchestrator names', { skip: !existsSync(omp) && 'omp is not installed', timeout: 120_000 }, async t => {
  const job = (name: string, model?: string, agent?: string) => ({ name, task: `JOB-${name}: say done`, solutionSpace: 'none', model, agent });
  let tasks = [job('A', 'mock/alpha:low'), job('B', 'mock/beta:8b:high'), job('C')];
  /** `JOB-x model effort` of every worker's first request. */
  let ran = new Set<string>();
  let system = '';
  /** The tools of the orchestrator's latest request. */
  let offered: string[] = [];
  /** The orchestrator's next turn starts the tasks, once per prompt. */
  let pending = false;
  const sentinel = 'worker-private-intermediate-value';
  const delivered = new Set<string>();
  let plannerRequests = 0;
  let firstDeliverySize = 0;
  let taskTools: string[] = [];
  let sonicTools: string[] = [];
  /** The system messages of each worker's latest request. */
  const workerSystem: Record<string, string> = {};
  const briefed = new Set<string>();
  const brief = 'Arkride worker:';
  /** The first idle-worker line the orchestrator was sent. */
  let idleLine = '';
  let workerSawIdle = false;
  let repeatedBrief = false;
  let plannerBriefed = false;
  let leaked = false;
  let blocked = false;
  let readPrivate = false;
  const skillBody = 'fixture-skill-body-value';
  let readSkill = false;
  let gotSkill = false;
  let triedHistory = false;
  let callId = 0;
  const call = (name: string, args: object, index = 0) => ({ index, id: `call${++callId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages = [], tools, reasoning_effort } = JSON.parse(body || '{}');
    const asked = JSON.stringify(messages.filter((message: { role: string }) => message.role === 'user'));
    // Side requests, such as judging the thinking level, come without tools.
    const marker = tools && model !== 'planner' && /JOB-\w/.exec(asked)?.[0];
    const names = () => tools.map((tool: { function: { name: string } }) => tool.function.name);
    const systemText = JSON.stringify(messages.filter(({ role }: { role: string }) => role === 'system' || role === 'developer'));
    if (marker === 'JOB-A') taskTools = names();
    if (marker === 'JOB-F') sonicTools = names();
    if (marker) {
      ran.add(`${marker} ${model} ${reasoning_effort}`);
      workerSystem[marker] = systemText;
      const input = JSON.stringify(messages);
      if (input.includes(brief)) briefed.add(marker);
      workerSawIdle ||= input.includes('Idle workers: ');
      if (marker === 'JOB-F') gotSkill ||= input.includes(skillBody);
      if (input.indexOf(brief) !== input.lastIndexOf(brief)) repeatedBrief = true;
    }
    let delta: object = { content: marker ? `FINAL-${marker}` : 'done' };
    if (marker === 'JOB-A' && !readPrivate) {
      readPrivate = true;
      delta = { tool_calls: [call('read', { path: 'private.txt', i: 'Reading worker input' })] };
    }
    if (marker === 'JOB-F' && !readSkill) {
      readSkill = true;
      delta = { tool_calls: [call('read', { path: 'skill://fixture-skill', i: 'Reading the named skill' })] };
    }
    if (tools && model === 'planner') {
      offered = names();
      plannerRequests++;
      const input = JSON.stringify(messages);
      plannerBriefed ||= input.includes(brief);
      leaked ||= input.includes(sentinel);
      idleLine ||= /Idle workers: [^"\\]*/.exec(input)?.[0] ?? '';
      blocked ||= input.includes('Never fetch worker history');
      for (const { name } of tasks) if (input.includes(`FINAL-JOB-${name}`)) delivered.add(name);
      if (plannerRequests === 2) firstDeliverySize = delivered.size;
      if (pending) {
        pending = false;
        system = systemText;
        const calls = [call('task', { context: 'test', tasks })];
        if (plannerRequests === 1) calls.push(call('wait', { i: 'Waiting for workers' }, 1));
        delta = { tool_calls: calls };
      } else if (!triedHistory && input.includes('FINAL-JOB-A')) {
        triedHistory = true;
        delta = { tool_calls: [call('read', { path: 'history://A?detail=full', i: 'Reading worker history' })] };
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' },
    ]) {
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12_000, completion_tokens: 100, total_tokens: 12_100 } })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  const model = (id: string) => ({ id, reasoning: true, thinking: { efforts: ['low', 'medium', 'high'], mode: 'effort' }, contextWindow: 100_000, maxTokens: 4000 });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const mock = { baseUrl, api: 'openai-completions', auth: 'none', models: ['planner', 'alpha', 'beta:8b'].map(model) };
  await writeFile(join(folder, 'models.yml'), JSON.stringify({ providers: { mock } }));
  await writeFile(join(folder, 'private.txt'), sentinel);
  await mkdir(join(folder, 'skills', 'fixture-skill'), { recursive: true });
  await writeFile(join(folder, 'skills', 'fixture-skill', 'SKILL.md'), `---\nname: fixture-skill\ndescription: Use for fixture work.\n---\n\n${skillBody}\n`);
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = folder;

  /** Settles the wait below; called whenever the session reports a change. */
  let changed = () => {};
  const host: SessionHost = {
    folder,
    omp,
    settings: { maxWorkers: 4 } as SessionHost['settings'],
    webui: null,
    quota: async () => ({ accounts: [] }),
    browserTool: async () => [],
    push: () => changed(),
    changed: () => {},
    commands: () => {},
    mcpChanged: () => {},
    attention: () => {},
    mergeTool: async () => '',
    isolate: async () => {},
    filesChanged: () => {},
  };
  const planner = { model: 'mock/planner', thinking: '' };
  const workers = [
    { model: 'mock/alpha', thinking: 'low' },
    { model: 'mock/beta:8b', thinking: 'high' },
  ];
  const session = new Session({ id: 's', projectId: 'p', title: '', updatedAt: 0, planner, workers, approval: 'yolo', assistants: [] }, folder, host);
  t.after(async () => {
    await session.stop();
    if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = agentDir;
    server.closeAllConnections();
    server.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 10 });
  });

  const run = async (prompt: string, workerCount: number) => {
    ran = new Set();
    pending = true;
    await session.prompt(prompt);
    const { promise, resolve } = Promise.withResolvers<void>();
    changed = () => {
      if (ran.size >= workerCount && !session.hasWork) resolve();
    };
    changed();
    await promise;
    return [...ran].sort();
  };

  // C named no model, so it takes the first of the chosen ones.
  assert.deepEqual(await run('Go', 3), ['JOB-A alpha low', 'JOB-B beta:8b high', 'JOB-C alpha low']);
  assert.deepEqual(briefed, new Set(['JOB-A', 'JOB-B', 'JOB-C']));
  assert.equal(repeatedBrief, false);
  assert.equal(plannerBriefed, false);
  assert.deepEqual(delivered, new Set(['A', 'B', 'C']));
  assert.equal(firstDeliverySize, 3, 'the very next planner request receives the whole batch');
  assert.equal(plannerRequests, 3, 'task + wait, history attempt, blocked result');
  for (const tool of ['edit', 'ast_edit', 'eval']) assert.ok(!offered.includes(tool), `planner received ${tool}`);
  for (const tool of ['write', 'bash', 'task', 'wait']) assert.ok(offered.includes(tool), `planner missing ${tool}`);
  for (const tool of ['edit', 'eval']) assert.ok(taskTools.includes(tool), `task missing ${tool}`);
  assert.ok(triedHistory);
  assert.ok(blocked);
  assert.equal(leaked, false);
  assert.equal(idleLine, '', 'no worker is idle yet at the first prompt');
  const worker = (await session.snapshot()).agents.find(agent => agent.meta.id === 'A');
  assert.ok(worker && JSON.stringify(worker.items).includes(sentinel));
  assert.ok(system.includes('`mock/beta:8b:high`'), 'the orchestrator is told the choices');
  assert.ok(system.includes('fixture-skill'), 'the orchestrator sees the skills to choose from');

  // A changed pool reaches the running session.
  await session.assign(planner, [{ model: 'mock/beta:8b', thinking: 'medium' }, workers[0]!]);
  tasks = [job('D', 'mock/beta:8b:medium'), job('E')];
  assert.deepEqual(await run('Go again', 2), ['JOB-D beta:8b medium', 'JOB-E beta:8b medium']);
  assert.match(idleLine, /\bA \(task\) 12K context, idle \d+ min/);
  const shown = (await session.snapshot()).agents.find(agent => agent.meta.id === 'main')!.items;
  const saved = (await loadHistory(session.record.sessionFile!)).agents[0]!.transcript.items;
  for (const items of [shown, saved]) {
    assert.ok(items.length > 0);
    assert.ok(!JSON.stringify(items).includes('Idle workers: '), 'the line is for the model only');
  }

  // And so does going back to a single model, which needs no naming.
  await session.assign(planner, [workers[0]!]);
  tasks = [job('F', undefined, 'sonic')];
  assert.deepEqual(await run('Go once more', 1), ['JOB-F alpha low']);
  for (const tool of ['read', 'edit', 'write', 'bash']) assert.ok(sonicTools.includes(tool), `sonic missing ${tool}`);
  for (const tool of ['eval', 'web_search']) assert.ok(!sonicTools.includes(tool), `sonic received ${tool}`);
  assert.ok(workerSystem['JOB-A']!.includes('# Internal URLs'));
  assert.ok(!workerSystem['JOB-F']!.includes('# Internal URLs'));
  assert.ok(workerSystem['JOB-F']!.includes('# Tool Inventory'));
  assert.ok(briefed.has('JOB-F'), 'a trimmed worker still gets the brief');
  assert.ok(!workerSystem['JOB-F']!.includes('fixture-skill'));
  assert.ok(gotSkill, 'a skill it does not see listed can still be read by name');
  assert.equal(workerSawIdle, false);

  // With workers off the restarted omp has no way to start one.
  await session.assign(planner, [workers[0]!], true);
  offered = [];
  await session.prompt('Go alone');
  const alone = Promise.withResolvers<void>();
  changed = () => {
    if (offered.length && !session.hasWork) alone.resolve();
  };
  changed();
  await alone.promise;
  assert.deepEqual(
    ['task', 'ask', 'edit'].map(name => offered.includes(name)),
    [false, false, true],
  );
});

test('a saved worker limit is auto or held to 1 to 5, and auto runs up to 3', () => {
  assert.deepEqual([32, 5, 2, 0, -3, Number.NaN, undefined, 'many', 'auto'].map(clampWorkers), [5, 5, 2, 1, 1, 1, 1, 1, 'auto']);
  assert.deepEqual(([4, 'auto', 9] as const).map(workerCap), [4, 3, 5]);
});

test('a chosen number of workers is the target and the ceiling, while auto leaves it to the orchestrator', () => {
  const prompt = (maxWorkers: number | 'auto') => orchestratorPrompt({ hasAssistant: false, pool: [], asks: false, maxWorkers });
  const howMany = (maxWorkers: number | 'auto') => /\*\*How many:\*\*.*/.exec(prompt(maxWorkers))![0];
  assert.match(howMany(1), /one worker at work at a time/);
  for (const limit of [2, 3, 5]) {
    assert.match(howMany(limit), new RegExp(`have ${limit} at work at the same time`));
    assert.match(howMany(limit), new RegExp(`Never have more than ${limit} at work`));
  }
  assert.match(howMany('auto'), /1 to 3 at work at the same time/);
  assert.doesNotMatch(howMany('auto'), /the user chose/);
  // One worker at a time holds all the work, so only the others plan a split.
  assert.deepEqual(
    ([1, 2, 'auto'] as const).map(limit => prompt(limit).includes('**Split first:**')),
    [false, true, true],
  );
});

test('role filters only remove active tools, preserving host tools, custom agents and narrower permissions', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(folder, 'pool.ts');
  workerPoolArgs(file, [], '');
  // The generated extension exists only in this test's temporary folder.
  const { default: extension } = await import(pathToFileURL(file).href);
  const common = ['read', 'grep', 'glob', 'wait', 'mcp_example'];
  const all = [...common, 'write', 'edit', 'ast_edit', 'bash', 'eval', 'web_search'];
  const filter = async (name: string, active = all, kind = 'sub') => {
    const handlers: Record<string, (event: object, ctx: object) => Promise<void>> = {};
    let changed: string[] | undefined;
    extension({
      on: (name: string, handler: (typeof handlers)[string]) => (handlers[name] = handler),
      getActiveTools: () => active,
      setActiveTools: async (tools: string[]) => {
        changed = tools;
      },
    });
    await handlers.session_start!({}, { agent: { kind, name, id: 'DisplayName' } });
    return changed;
  };
  const host = ['task', 'todo', 'ask', 'unraid_assistant'];
  assert.deepEqual(await filter('Main', [...all, ...host], 'main'), [...common, 'write', 'bash', 'web_search', ...host]);
  assert.deepEqual(await filter('Sonic'), [...common, 'write', 'edit', 'ast_edit', 'bash']);
  assert.deepEqual(await filter('reviewer'), [...common, 'bash', 'web_search']);
  for (const role of ['scout', 'security-reviewer']) assert.deepEqual(await filter(role), [...common, 'web_search']);
  assert.deepEqual(await filter('sonic', ['read', 'eval']), ['read']);
  assert.equal(await filter('reviewer', ['read']), undefined);
  for (const role of ['task', 'custom', 'advisor']) assert.equal(await filter(role), undefined);
});

test('scout and sonic get a system prompt without skills and URL reference on every prompt, the brief once', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(folder, 'pool.ts');
  workerPoolArgs(file, [], '');
  // The generated extension exists only in this test's temporary folder.
  const { default: extension } = await import(pathToFileURL(file).href);
  type Start = (event: object, ctx: object) => { systemPrompt?: string | string[]; message?: object } | undefined;
  const load = (name: string, kind = 'sub') => {
    const handlers: Record<string, Start> = {};
    extension({ on: (event: string, handler: Start) => (handlers[event] = handler) });
    return (systemPrompt: string | string[]) => handlers.before_agent_start!({ systemPrompt, prompt: 'Go' }, { agent: { kind, name } });
  };
  const skills = 'Matching skill → MUST read skill://<name> first.\n<skills>\n- a: does a\n- b: does b\n</skills>\n';
  const urls = '# Internal URLs\n- skill://<name>: instructions\n\n';
  const full = `Intro\n# Skills & Rules\n${skills}<rules>\n- keep: this rule\n</rules>\n\n${urls}# Tool Inventory\nread, bash\n`;
  const short = 'Intro\n# Skills & Rules\n<rules>\n- keep: this rule\n</rules>\n\n# Tool Inventory\nread, bash\n';

  for (const name of ['scout', 'Sonic']) {
    const start = load(name);
    const first = start(full);
    assert.equal(first?.systemPrompt, short);
    assert.ok(first?.message);
    const blocks = [full, 'Project'];
    assert.deepEqual(start(blocks), { systemPrompt: [short, 'Project'] }, 'overridden again, not briefed again');
    assert.deepEqual(blocks, [full, 'Project'], 'the event is left alone');
    for (const partial of [`${urls}no inventory`, '<skills>\n- a: does a\n</skills>\n', '']) assert.equal(start(partial)?.systemPrompt, partial);
  }
  for (const name of ['task', 'reviewer', 'security-reviewer', 'custom']) {
    const start = load(name);
    const first = start(full);
    assert.ok(first?.message);
    assert.equal('systemPrompt' in first, false, name);
    assert.equal(start(full), undefined);
  }
  assert.equal(load('Main', 'main')(full), undefined);
});

test('the orchestrator is told of idle workers with a message of the user, and nobody else is', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(folder, 'pool.ts');
  const roster = join(folder, 'workers.json');
  workerPoolArgs(file, [], roster);
  // The generated extension exists only in this test's temporary folder.
  const { default: extension } = await import(pathToFileURL(file).href);
  type Start = (event: object, ctx: object) => { message?: { customType: string; display: boolean; content: string } } | undefined;
  const handlers: Record<string, Start> = {};
  extension({ on: (event: string, handler: Start) => (handlers[event] = handler) });
  const start = (prompt: string, reason = 'prompt', kind = 'main') => handlers.before_agent_start!({ prompt, reason, systemPrompt: '' }, { agent: { kind, name: 'task' } })?.message;

  assert.equal(start('Go'), undefined, 'no file');
  await writeFile(roster, '[{"id":');
  assert.equal(start('Go'), undefined, 'half a file');
  await writeFile(roster, '[]');
  assert.equal(start('Go'), undefined, 'nobody idle');

  const ago = (minutes: number) => Date.now() - minutes * 60_000;
  await writeFile(
    roster,
    JSON.stringify([
      { id: 'PickerEngineer', role: 'task', contextTokens: 62_400, endedAt: ago(12) },
      { id: 'Finder', role: 'scout', contextTokens: 8_000, endedAt: ago(90) },
    ]),
  );
  assert.deepEqual(start('Go'), {
    customType: 'arkride-workers',
    display: false,
    content: 'Idle workers: PickerEngineer (task) 62K context, idle 12 min, start a new one if little needs rereading; Finder (scout) 8K context, idle 90 min',
  });
  for (const [thousands, minutes, advice] of [
    [21, 61, ', start a new one'],
    [36, 61, ', start a new one'],
    [20, 61, ''],
    [21, 60, ''],
    [35, 60, ''],
    [36, 60, ', start a new one if little needs rereading'],
  ] as const) {
    await writeFile(roster, JSON.stringify([{ id: 'A', role: 'task', contextTokens: thousands * 1000, endedAt: ago(minutes) }]));
    assert.equal(start('Go')?.content, `Idle workers: A (task) ${thousands}K context, idle ${minutes} min${advice}`);
  }
  assert.equal(start(relayPrompt('A', 'more')), undefined);
  assert.equal(start('/compact'), undefined);
  assert.equal(start('', 'revive'), undefined);
  assert.notEqual(start('Go', 'prompt', 'sub')?.customType, 'arkride-workers');
  assert.equal(start('Go', 'prompt', 'sub'), undefined);
});

test('only the orchestrator defaults to batch wake and cannot fetch worker transcripts even without a result', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(folder, 'pool.ts');
  workerPoolArgs(file, [], '');
  // The generated extension exists only in this test's temporary folder.
  const { default: extension } = await import(pathToFileURL(file).href);
  const handlers: Record<string, (event: object, ctx: object) => { block?: boolean; input?: object } | undefined> = {};
  extension({ on: (name: string, handler: (typeof handlers)[string]) => (handlers[name] = handler) });
  const call = (toolName: string, path: string, kind = 'main') => handlers.tool_call!({ toolName, input: { path } }, { agent: { kind } });
  const task = (input: object, kind = 'main') => handlers.tool_call!({ toolName: 'task', input }, { agent: { kind } });
  const first = { name: 'A', task: 'first', model: 'mock/alpha:low', wake: 'each' };
  const batch = { context: 'shared', tasks: [first, { name: 'B', task: 'second', solutionSpace: 'none' }] };
  assert.deepEqual(task(batch), { input: { ...batch, wake: 'all' } });
  assert.equal(first.wake, 'each');
  assert.equal(task({ ...batch, wake: 'each' }), undefined);
  assert.equal(task({ tasks: [first] }), undefined);
  assert.equal(task(batch, 'sub'), undefined);

  for (const [tool, path] of [
    ['read', 'history://Missing'],
    ['read', 'history://full'],
    ['read', 'history://A?detail=full'],
    ['read', 'history://B:2-5:raw'],
    ['grep', 'src;history://A.B?turns=-1'],
    ['glob', '*.ts history://B/*'],
    ['grep', 'history://Main;history://MainEngineer'],
  ] as const) {
    assert.equal(call(tool, path)?.block, true, path);
    assert.equal(call(tool, path, 'sub'), undefined);
  }
  for (const path of ['history://', 'history://Main?detail=full', 'history://current/full', 'src/main/session.ts', 'session://old', 'agent://A']) {
    assert.equal(call('read', path), undefined, path);
  }
  assert.equal(call('write', 'agent://B'), undefined);
  assert.equal(call('read', 'agent://B'), undefined);
});

test('one user message starts at most five workers, over any number of task calls', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  for (const pool of [[], ['a/one:high', 'b/two']]) {
    const file = join(folder, `pool-${pool.length}.ts`);
    workerPoolArgs(file, pool, '');
    const { default: extension } = await import(pathToFileURL(file).href);
    const handlers: Record<string, (event: object) => { block?: boolean; model?: string } | undefined> = {};
    extension({ on: (name: string, handler: (typeof handlers)[string]) => (handlers[name] = handler) });
    const input = (text: string) => handlers.input!({ text });
    const spawn = (patterns = ['c/other'], agent = 'task') => handlers.before_subagent_spawn!({ agent, patterns });

    input('Do it');
    assert.equal(spawn()?.model, pool[0]);
    assert.equal(spawn(['b/two:low'])?.block, undefined);
    assert.equal(spawn(['c/other'], 'reviewer'), undefined);
    spawn();
    spawn();
    assert.equal(spawn()?.block, true);
    // Passing a message on to an existing worker is not a new task.
    input(relayPrompt('A', 'more'));
    assert.equal(spawn()?.block, true);
    input('Now something else');
    assert.equal(spawn()?.block, undefined);
  }
});
