import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { isolatedModel } from '../src/shared/isolated.ts';
import { clampWorkers, workerCap } from '../src/shared/limits.ts';
import { ISOLATED_TOOL, orchestratorPrompt, relayPrompt } from '../src/main/prompt.ts';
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
  let sandboxTools: string[] = [];
  let sandboxWrite = false;
  let commandSent = false;
  let commandResult = '';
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
    if (marker === 'JOB-G') sandboxTools = names();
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
    if (marker === 'JOB-G' && !sandboxWrite) {
      sandboxWrite = true;
      delta = { tool_calls: [call('write', { path: 'strict.txt', content: 'project contents', i: 'Saving project output' })] };
    }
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
      } else if (asked.includes('Isolated command')) {
        if (!commandSent) {
          commandSent = true;
          delta = { tool_calls: [call('sandbox_command', { command: 'echo sandbox-rpc-ok', i: 'Checking isolated command' })] };
        } else commandResult = JSON.stringify(messages.filter((message: { role: string }) => message.role === 'tool'));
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
  const sandbox = process.env.ARKRIDE_NETWORK_SANDBOX;
  delete process.env.ARKRIDE_NETWORK_SANDBOX;
  let session = new Session({ id: 's', projectId: 'p', title: '', updatedAt: 0, planner, workers, approval: 'yolo', assistants: [] }, folder, host);
  t.after(async () => {
    await session.stop();
    if (sandbox === undefined) delete process.env.ARKRIDE_NETWORK_SANDBOX;
    else process.env.ARKRIDE_NETWORK_SANDBOX = sandbox;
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
  for (const tool of ['edit', 'ast_edit', 'eval', 'web_search']) assert.ok(!offered.includes(tool), `planner received ${tool}`);
  for (const tool of ['write', 'bash', 'task', 'wait']) assert.ok(offered.includes(tool), `planner missing ${tool}`);
  for (const tool of ['edit', 'eval']) assert.ok(taskTools.includes(tool), `task missing ${tool}`);
  assert.ok(!taskTools.includes('web_search'));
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
  assert.ok(workerSystem['JOB-A']!.includes('# Internal URLs\\nSee help://read/urls.'));
  assert.ok(workerSystem['JOB-A']!.includes('fixture-skill'));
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
    ['task', 'ask', 'edit', 'eval', 'browser_tab', 'web_search'].map(name => offered.includes(name)),
    [false, false, true, true, true, false],
  );
  const overlay = JSON.parse(await readFile(join(folder, 'sessions', 's.yml'), 'utf8'));
  for (const key of ['browser', 'computer', 'web_search', 'fetch']) assert.equal(overlay[key].enabled, false, key);
  assert.equal(overlay.images.urls.enabled, false);
  assert.equal(overlay.mcp.namespaceThreshold, 0);
  assert.equal(overlay.mcp.evalNamespaces, false);

  await session.stop();
  process.env.ARKRIDE_NETWORK_SANDBOX = '1';
  session = new Session({ id: 'strict', projectId: 'p', title: '', updatedAt: 0, planner, workers, approval: 'yolo', assistants: [] }, folder, host);
  if (process.platform !== 'win32') {
    await session.prompt('Isolated command');
    assert.equal(session.status, 'failed');
    assert.match(JSON.stringify((await session.snapshot()).agents[0]!.items), /requires Windows/);
    return;
  }
  tasks = [job('G', 'mock/alpha:low')];
  assert.deepEqual(await run('Isolated command', 0), ['JOB-G alpha low']);
  assert.match(commandResult, /sandbox-rpc-ok/);
  assert.ok(offered.includes('browser_tab') && offered.includes('sandbox_command'));
  assert.ok(sandboxTools.includes('read') && sandboxTools.includes('edit'));
  assert.equal((await readFile(join(folder, 'strict.txt'), 'utf8')).trim(), 'project contents');
  for (const name of ['bash', 'eval', 'debug', 'lsp']) assert.ok(!offered.includes(name) && !sandboxTools.includes(name), name);
  await session.assign(planner, workers, true);
  offered = [];
  commandSent = false;
  commandResult = '';
  const single = Promise.withResolvers<void>();
  changed = () => {
    if (!session.hasWork) single.resolve();
  };
  await session.prompt('Isolated command');
  changed();
  await single.promise;
  assert.match(commandResult, /sandbox-rpc-ok/);
  assert.ok(offered.includes('edit') && offered.includes('sandbox_command') && offered.includes('browser_tab'));
  for (const name of ['bash', 'eval', 'debug', 'lsp', 'task']) assert.ok(!offered.includes(name), name);
});

test('a saved worker limit is auto or held to 1 to 5, and auto runs up to 3', () => {
  assert.deepEqual([32, 5, 2, 0, -3, Number.NaN, undefined, 'many', 'auto'].map(clampWorkers), [5, 5, 2, 1, 1, 1, 1, 1, 'auto']);
  assert.deepEqual(([4, 'auto', 9] as const).map(workerCap), [4, 3, 5]);
});

test('solo and team sessions route web searches through the extension or stop on the server', () => {
  for (const workersOff of [true, false]) {
    const prompt = (browser: boolean) => orchestratorPrompt({ hasAssistant: false, pool: [], asks: false, maxWorkers: 1, workersOff, browser });
    const desktop = prompt(true);
    assert.match(desktop, /including search.*browser_tab/);
    assert.match(desktop, /open a search engine/);
    assert.match(desktop, /disconnected.*stop web work/);
    if (!workersOff) assert.match(desktop, /Never delegate web access/);
    const server = prompt(false);
    assert.match(server, /Never fall back/);
    assert.match(server, /server has no browser extension.*Stop web work/);
    assert.doesNotMatch(server, /open a search engine/);
  }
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

test('isolated delegation selects services rather than limiting workers to one per service', () => {
  const prompt = (isolatedCount: number) => orchestratorPrompt({ hasAssistant: false, pool: [], asks: true, maxWorkers: 3, isolatedCount });
  assert.deepEqual(Object.keys(ISOLATED_TOOL.parameters.properties), ['providerIndex', 'task']);
  assert.deepEqual(ISOLATED_TOOL.parameters.required, ['task']);
  assert.equal(ISOLATED_TOOL.parameters.properties.providerIndex.minimum, 1);
  assert.match(prompt(1), /single selected isolated service is used automatically; omit `providerIndex`/);
  assert.match(prompt(2), /`providerIndex` \(1 through 2, in isolated selection order\)/);
  assert.match(prompt(2), /Never fall back to another service/);
  assert.match(prompt(1), /Reuse the same selected service for independent tasks concurrently, with at most 3 workers at work at once/);
  const isolatedOnly = orchestratorPrompt({ hasAssistant: false, pool: [], asks: true, maxWorkers: 'auto', isolatedCount: 1, isolatedOnly: true });
  assert.match(isolatedOnly, /with at most 3 workers at work at once/);
  assert.match(prompt(1), /do not relaunch the same task on the same service during this user turn/);
  assert.match(prompt(1), /You get status only/);
  assert.doesNotMatch(prompt(0), /## Isolated worker/);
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
  const host = ['task', 'todo', 'ask', 'unraid_assistant', 'browser_tab'];
  assert.deepEqual(await filter('Main', [...all, ...host], 'main'), [...common, 'write', 'bash', ...host]);
  assert.deepEqual(await filter('Sonic'), [...common, 'write', 'edit', 'ast_edit', 'bash']);
  assert.deepEqual(await filter('reviewer'), [...common, 'bash']);
  for (const role of ['scout', 'security-reviewer']) assert.deepEqual(await filter(role), common);
  assert.deepEqual(await filter('sonic', ['read', 'eval']), ['read']);
  assert.equal(await filter('reviewer', ['read']), undefined);
  for (const role of ['task', 'custom', 'advisor']) assert.deepEqual(await filter(role), [...common, 'write', 'edit', 'ast_edit', 'bash', 'eval']);
});

test('only the desktop main agent can use browser_tab or isolated_worker, even after startup', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const alternatives = [
    'web_search',
    'web_fetch',
    'browser',
    'mcp__playwright__browser_click',
    'mcp__chrome_devtools__list_pages',
    'mcp__fetch__fetch',
    'mcp__browserbase__navigate',
    'mcp__firecrawl__scrape',
    'mcp__custom__open_url',
  ];
  for (const mode of ['team', 'solo', 'server', 'worker']) {
    const file = join(folder, `${mode}.ts`);
    workerPoolArgs(file, [], mode === 'solo' ? null : 'workers.json', mode !== 'server');
    // Each mode loads its own extension generated in the temporary folder.
    const { default: extension } = await import(pathToFileURL(file).href);
    const handlers: Record<string, (event: object, ctx: object) => { block: boolean; reason: string } | undefined> = {};
    let active = ['read', 'edit', 'eval', 'browser_tab', 'isolated_worker', ...alternatives];
    extension({
      on: (name: string, handler: (typeof handlers)[string]) => (handlers[name] = handler),
      getActiveTools: () => active,
      setActiveTools: (tools: string[]) => (active = tools),
    });
    const ctx = { agent: { kind: mode === 'worker' ? 'sub' : 'main', name: 'task' } };
    await handlers.session_start!({}, ctx);
    const call = (toolName: string, input: object) => handlers.tool_call!({ toolName, input }, ctx);
    const relay = mode === 'team' || mode === 'solo';
    assert.deepEqual(active, ['read', ...(mode === 'solo' || mode === 'worker' ? ['edit', 'eval'] : []), ...(relay ? ['browser_tab', 'isolated_worker'] : [])]);
    assert.equal(call('isolated_worker', { task: 'review' })?.block, relay ? undefined : true);
    assert.equal(call('browser_tab', { action: 'list' })?.block, relay ? undefined : true);
    for (const tool of alternatives) assert.equal(call(tool, {})?.block, true, tool);
    assert.equal(call('mcp__custom__load', { source: { images: ['https://example.org/image.jpg'] } })?.block, true);
    assert.equal(call('mcp__custom__load', { source: { images: ['image.jpg'] } }), undefined);
    for (const tool of ['read', 'grep', 'glob']) {
      for (const path of [
        'https://example.org',
        'a;!HTTP://localhost',
        '*.ts localhost:8080/',
        '127.0.0.1:3000/x',
        '[::1]:8080/',
        'dev:8000/page',
        'www.example.org/image.png:raw',
        'mcp://https://example.org/',
        'ws://localhost:9222/',
      ]) {
        assert.match(call(tool, { path })?.reason ?? '', /browser_tab/, `${mode}: ${tool} ${path}`);
      }
      for (const path of ['src/a.ts:123', 'C:\\work\\a.ts:1-8', 'skill://test', 'git://log', 'local://1.log', 'help://read/urls', 'agent://A']) {
        assert.equal(call(tool, { path, pattern: 'https://' }), undefined, path);
      }
    }
    for (const command of [
      'curl -L "$url"',
      'echo ok && wget https://example.org',
      'Invoke-WebRequest $url',
      'node -e "fetch(url)"',
      'python -c "requests.get(url)"',
      'mcp__playwright__browser_click',
      'mcp-custom load --url https://example.org',
      'o2ctl mcp mount external --url https://example.org',
      'curl --location https://example.org/redirect > result.html',
      'cat < https://example.org/image.jpg',
      'exec 3<>/dev/tcp/example.org/80',
      'node script.js https://example.org',
      'python -c "import socket; socket.socket()"',
      `node -e "require('node:https').get(url)"`,
    ]) {
      assert.equal(call('bash', { command })?.block, true, command);
    }
    for (const code of ['await browser.open({})', 'await tool.web_search({})', 'await fetch(url)', 'import("https://example.org/script.js")', 'from urllib.request import urlopen']) {
      assert.equal(call('eval', { code })?.block, true, code);
    }
    for (const command of ['git fetch origin', 'git clone https://example.org/repo', 'grep https://example.org README.md', 'npm install playwright', 'rg curl src']) {
      assert.equal(call('bash', { command }), undefined, command);
    }
    assert.equal(call('bash', { command: 'o2ctl mcp mount project -- node ./local.js' }), undefined);
    assert.equal(call('eval', { code: 'print(read("local://1.log"))' }), undefined);
  }
});

test('workers trim references by role on every prompt and receive the brief once', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const file = join(folder, 'pool.ts');
  workerPoolArgs(file, [], '');
  // The generated extension exists only in this test's temporary folder.
  const { default: extension } = await import(pathToFileURL(file).href);
  type Start = (event: object, ctx: object) => { systemPrompt?: string | string[]; message?: { content: string } } | undefined;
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
    assert.match(first.message.content, /Never fall back.*Refer web requests to the orchestrator/);
    const blocks = [full, 'Project'];
    assert.deepEqual(start(blocks), { systemPrompt: [short, 'Project'] }, 'overridden again, not briefed again');
    assert.deepEqual(blocks, [full, 'Project'], 'the event is left alone');
    for (const partial of [`${urls}no inventory`, '<skills>\n- a: does a\n</skills>\n', '']) assert.equal(start(partial)?.systemPrompt, partial);
  }
  const reference = [
    '# Internal URLs',
    'Most FS/bash tools resolve these; path selectors in help://read/urls.',
    '- skill://<name>: instructions; append /<path> for a file.',
    '- agent://<id>: latest completed output; write = message. agent://peers lists agents.',
    'For yourself or a live child you spawned, write agent://<id>/model.',
    '- history://<id>: read-only transcript numbered by user turn.',
    '- local://<name>.md: shared artifact.',
    'local://<N>.log: spill (truncated tool output, shaped original).',
    '- proc://<id>: status/output; proc://<id>/kill cancels jobs.',
    '',
    '',
  ].join('\n');
  const standard = full.replace(urls, reference);
  const task = load('Task');
  const firstTask = task(standard);
  assert.ok(firstTask?.message);
  assert.match(firstTask.message.content, /todo tool.*: Progress: N%.*Checking layout: Progress: 35%/);
  const compact = firstTask.systemPrompt;
  assert.ok(typeof compact === 'string' && compact.length < standard.length);
  assert.equal(compact.replace(/^# Internal URLs\n[\s\S]*?(?=^# Tool Inventory$)/m, ''), full.replace(urls, ''));
  for (const hint of ['# Internal URLs', 'help://read/urls', 'skill://<name>', 'agent://<id>', 'agent://peers', 'local://', 'proc://']) assert.ok(compact.includes(hint), hint);
  const blocks = [standard, 'Project'];
  assert.deepEqual(task(blocks), { systemPrompt: [compact, 'Project'] });
  assert.deepEqual(task(standard.replace('For yourself', '- For yourself')), { systemPrompt: compact });
  assert.deepEqual(blocks, [standard, 'Project']);
  for (const unchanged of [
    compact,
    reference,
    standard.replace('Most FS/bash tools', 'Project tools'),
    standard.replace('# Tool Inventory', '# Local rules\nNever edit secrets.\n# Tool Inventory'),
    standard.replace(reference, '# Internal URLs\nMost FS/bash tools resolve these; see help://read/urls.\n- skill://a\n- agent://a\n- local://a\n- proc://a\n'),
  ]) {
    assert.equal(task(unchanged), undefined);
  }

  for (const name of ['task', 'reviewer', 'security-reviewer', 'custom']) {
    const start = load(name);
    const first = start(full);
    assert.ok(first?.message);
    assert.match(first.message.content, /Never fall back.*Refer web requests to the orchestrator/);
    assert.equal('systemPrompt' in first, false, name);
    assert.equal(start(full), undefined);
    if (name !== 'task') assert.equal(start(standard), undefined);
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
    assert.equal(spawn([isolatedModel('11111111-1111-4111-8111-111111111111')])?.block, true);
    assert.equal(spawn(['a/one', 'isolated/other'], 'reviewer')?.block, true);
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
