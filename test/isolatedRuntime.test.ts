import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { link, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { IsolatedFailure, runIsolated, type IsolatedDelegation } from '../src/main/isolated.ts';
import { isolatedExtension } from '../src/main/isolatedExtension.ts';
import { saveMcp, setMcpEnabled } from '../src/main/mcp.ts';

const entry = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Example',
  profile: 'sandbox',
  provider: 'example',
  model: 'sample',
  modelName: 'Sample',
  baseUrl: 'https://example.invalid/v1',
};

const tools = 'Isolated tools: project_list, project_read, project_write';
const model = { provider: entry.provider, id: entry.model };
const withMcp = `${tools}\nMCP: ${JSON.stringify([{ name: 'mcp__sample_lookup', server: 'sample' }])}`;
const ack = (id: string) => ({ type: 'response', id, success: true });
const finish = [
  { type: 'message_end', message: { role: 'assistant', content: 'Finished', stopReason: 'stop' } },
  { type: 'prompt_result', status: 'completed', sessionSettled: true },
];
const attest =
  (message: string) =>
  ({ id }: { id: string }) => [...(message ? [{ type: 'extension_ui_request', id: 'tools', method: 'notify', message }] : []), ack(id)];

async function isolatedRpc(t: TestContext, workerAccess?: 'read-write') {
  const replies: Record<string, object> = {
    prompt: ({ id }: { id: string }) => [ack(id), ...finish],
    set_host_tools: { toolNames: ['isolated_workers'] },
  };
  const folder = await mkdtemp(join(tmpdir(), 'isolated-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const cwd = join(folder, 'project');
  await mkdir(cwd);
  const agent = join(folder, '.omp', 'profiles', entry.profile, 'agent');
  await mkdir(agent, { recursive: true });
  await writeFile(join(folder, '.omp', 'arkride-isolated.json'), JSON.stringify([{ ...entry, workerAccess, root: realpathSync.native(cwd) }]));
  const exe = process.platform === 'win32' ? join(folder, 'omp', 'omp.exe') : join(folder, '.local', 'bin', 'omp');
  await mkdir(dirname(exe), { recursive: true });
  await writeFile(exe, '', { mode: 0o755 });
  const sent: { type: string; id: string; message?: string; tools?: { name: string; loadMode: string; parameters: object }[]; isError?: boolean; result?: { content: { text: string }[] } }[] = [];
  const spawn = t.mock.method(childProcess, 'spawn', (_omp: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    assert.equal(options.env.OMP_TEST_SECRET, undefined);
    assert.equal(args[args.indexOf('--profile') + 1], entry.profile);
    assert.equal(args[args.indexOf('--approval-mode') + 1], 'yolo');
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null });
    const emit = (frame: object) => child.stdout.write(`${JSON.stringify(frame)}\n`);
    createInterface(child.stdin).on('line', line => {
      const command = JSON.parse(line);
      sent.push(command);
      const reply = replies[command.type];
      if (typeof reply === 'function') (reply(command, emit) as object[]).forEach(emit);
      else emit({ type: 'response', id: command.id, success: true, data: reply });
    });
    child.stdin.on('finish', () => child.emit('close', 0));
    setImmediate(() => emit({ type: 'ready' }));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  for (const key of ['LOCALAPPDATA', 'USERPROFILE', 'HOME', 'OMP_TEST_SECRET']) {
    const previous = process.env[key];
    process.env[key] = folder;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const run = (message: string, provider: string, project = cwd, delegation?: IsolatedDelegation) => {
    replies.negotiate_protocol = attest(message);
    replies.get_state = { model: { ...model, provider } };
    return runIsolated(project, '/clear private task', new AbortController().signal, () => {}, 'yolo', entry.id, delegation);
  };
  const files = { user: join(agent, 'mcp.json'), isolated: true };
  return { run, files, sent, spawn, replies, folder, cwd };
}

test('Isolated sends no task until both the restricted tools and the model match', async t => {
  const { run, files, sent, spawn, replies, folder } = await isolatedRpc(t);
  const other = join(folder, 'other');
  await mkdir(other);
  await assert.rejects(runIsolated(other, 'private task', new AbortController().signal, () => {}, 'yolo', entry.id));
  assert.equal(spawn.mock.callCount(), 0);
  await assert.rejects(run('', model.provider));
  await assert.rejects(run(`${tools}, bash`, model.provider));
  await assert.rejects(run(tools, 'other'));
  saveMcp(files, { scope: 'user', name: 'sample', transport: 'stdio', command: 'sample' });
  await assert.rejects(run(withMcp, model.provider));
  setMcpEnabled(files, 'user', 'sample', true);
  await assert.rejects(run(tools, model.provider));
  assert.doesNotMatch(JSON.stringify(sent), /private task/);
  await run(withMcp, model.provider);
  const prompts = sent.filter(command => command.type === 'prompt');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!.message!, /\/clear private task/);
  assert.match(prompts[0]!.message!, /isolated session.*Bash\/shell/);
  assert.match(prompts[0]!.message!, /listed, approved MCP tools/);
  assert.doesNotMatch(prompts[0]!.message!, /isolated_workers|sample|desktop review/);
  assert.ok(!prompts[0]!.message!.trimStart().startsWith('/'));
  const beforeMove = spawn.mock.callCount();
  const root = realpathSync.native(other);
  await rm(files.user);
  await writeFile(join(folder, '.omp', 'arkride-isolated.json'), JSON.stringify([{ ...entry, root }]));
  await assert.rejects(run(tools, model.provider));
  assert.equal(spawn.mock.callCount(), beforeMove);
  await assert.rejects(run(withMcp, model.provider, other));
  await run(tools, model.provider, other);
  const [, args, options] = spawn.mock.calls.at(-1)!.arguments as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
  assert.equal(args[args.indexOf('--cwd') + 1], root);
  assert.equal(JSON.parse(options.env.ARKRIDE_ISOLATED!).root, root);
  replies.prompt = ({ id }: { id: string }) => [{ type: 'response', id, success: false, error: entry.baseUrl }];
  await assert.rejects(run(tools, model.provider, other), (error: Error) => !error.message.includes(entry.baseUrl));
});

test('isolated failures report safe diagnostics for each runtime phase', async t => {
  const { run, cwd, replies } = await isolatedRpc(t);
  const check = (category: ConstructorParameters<typeof IsolatedFailure>[0]) => (error: unknown) => {
    assert.ok(error instanceof IsolatedFailure);
    assert.equal(error.message, new IsolatedFailure(category).message);
    assert.doesNotMatch(error.message, /private|secret|example\.invalid/);
    return true;
  };

  await assert.rejects(run(tools, model.provider, join(cwd, 'missing')), check('configuration'));
  await assert.rejects(run('unexpected secret', model.provider), check('verification'));
  await assert.rejects(run(tools, 'other'), check('verification'));

  replies.prompt = ({ id }: { id: string }) => [{ type: 'response', id, success: false, error: 'secret provider failure' }];
  await assert.rejects(run(tools, model.provider), check('execution'));
  replies.prompt = ({ id }: { id: string }) => [ack(id), { type: 'message_update', assistantMessageEvent: { type: 'error', error: 'secret stream failure' } }];
  await assert.rejects(run(tools, model.provider), check('execution'));
  replies.prompt = ({ id }: { id: string }) => [ack(id), { type: 'prompt_result', status: 'completed' }];
  await assert.rejects(run(tools, model.provider), check('no-reply'));

  const stop = new AbortController();
  const reason = new Error('cancelled');
  stop.abort(reason);
  await assert.rejects(
    runIsolated(cwd, 'private', stop.signal, () => {}, 'yolo', entry.id),
    error => error === reason,
  );
});

test('review exceptions produce a safe review diagnostic', async t => {
  const { cwd, replies } = await isolatedRpc(t, 'read-write');
  replies.negotiate_protocol = attest(tools);
  replies.get_state = { model };
  replies.prompt = ({ id }: { id: string }) => [ack(id), writeStart, request];
  await assert.rejects(
    runIsolated(
      cwd,
      'private task',
      new AbortController().signal,
      () => {},
      'yolo',
      entry.id,
      undefined,
      async () => {
        throw new Error('secret review failure');
      },
    ),
    (error: unknown) => error instanceof IsolatedFailure && error.message === new IsolatedFailure('review').message,
  );
});

const workersCall = (id: string, args: object) => ({ type: 'host_tool_call', id, toolCallId: `tool-${id}`, toolName: 'isolated_workers', arguments: args });

test('only the verified parent registers isolated_workers, rejects overrides and receives child results', async t => {
  const { run, sent, spawn, replies, cwd } = await isolatedRpc(t);
  const tasks = ['first', 'second'];
  replies.prompt = ({ id, message }: { id: string; message: string }) =>
    message.includes('private task') ? [ack(id), workersCall('override', { tasks, provider: 'other' }), workersCall('valid', { tasks })] : [ack(id), ...finish];
  replies.host_tool_result = ({ id }: { id: string }) => (id === 'valid' ? finish : []);
  const calls: unknown[] = [];
  const delegation: IsolatedDelegation = {
    limit: 2,
    async run(requests, signal, id, child) {
      calls.push([id, requests]);
      return Promise.all(
        requests.map(async task => {
          let text = '';
          await child(task, signal, event => {
            if (event.type === 'message_end' && typeof event.message.content === 'string') text = event.message.content;
          });
          return { status: 'completed' as const, text };
        }),
      );
    },
  };
  await assert.rejects(run(tools, 'other', cwd, delegation));
  assert.ok(!sent.some(command => command.type === 'set_host_tools'));
  sent.length = 0;
  await run(tools, model.provider, cwd, delegation);
  assert.deepEqual(calls, [['tool-valid', tasks]]);
  const sequence = sent.filter(command => ['get_state', 'set_host_tools', 'prompt'].includes(command.type));
  assert.deepEqual(
    sequence.slice(0, 3).map(command => command.type),
    ['get_state', 'set_host_tools', 'prompt'],
  );
  const registrations = sent.filter(command => command.type === 'set_host_tools');
  assert.equal(registrations.length, 1);
  const prompts = sent.filter(command => command.type === 'prompt').map(command => command.message!);
  assert.match(prompts[0]!, /call isolated_workers once.*up to 2/);
  for (const prompt of prompts) {
    assert.match(prompt, /Bash\/shell.*intentionally unavailable.*retry denied actions/);
    assert.match(prompt, /project_list.*project_read.*project_write.*No MCP/);
    assert.doesNotMatch(prompt, /desktop review/);
  }
  for (const child of prompts.slice(1)) {
    assert.match(child, /isolated worker/);
    assert.match(child, /No delegation/);
    assert.doesNotMatch(child, /isolated_workers/);
  }
  const registered = registrations[0]!.tools!;
  assert.deepEqual(
    registered.map(tool => [tool.name, tool.loadMode]),
    [['isolated_workers', 'essential']],
  );
  assert.deepEqual(registered[0]!.parameters, {
    type: 'object',
    additionalProperties: false,
    required: ['tasks'],
    properties: { tasks: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', minLength: 1, maxLength: 8192 } } },
  });
  assert.deepEqual(
    prompts.map(message => message.split('\n').at(-1)),
    ['/clear private task', ...tasks],
  );
  const results = sent.filter(command => command.type === 'host_tool_result');
  assert.equal(results.find(command => command.id === 'override')?.isError, true);
  assert.deepEqual(
    JSON.parse(results.find(command => command.id === 'valid')!.result!.content[0]!.text),
    tasks.map(() => ({ status: 'completed', text: 'Finished' })),
  );
  const launches = spawn.mock.calls.slice(1).map(({ arguments: args }) => {
    const [, flags, options] = args as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
    const { delegationLimit, ...grants } = JSON.parse(options.env.ARKRIDE_ISOLATED!);
    return { delegationLimit, grants, flags: ['--profile', '--model', '--cwd', '--tools', '--approval-mode'].map(flag => flags[flags.indexOf(flag) + 1]) };
  });
  assert.deepEqual(
    launches.map(launch => launch.delegationLimit),
    [2, undefined, undefined],
  );
  for (const launch of launches.slice(1)) assert.deepEqual(launch, { ...launches[0], delegationLimit: undefined });
});

test('host cancellation stops the delegate without sending a late reply or cancelling the parent', async t => {
  const { run, sent, replies, cwd } = await isolatedRpc(t);
  let emit!: (frame: object) => void;
  replies.prompt = ({ id }: { id: string }, send: typeof emit) => {
    emit = send;
    return [ack(id), workersCall('cancel', { tasks: ['review'] })];
  };
  let cancelled = false;
  await run(tools, model.provider, cwd, {
    limit: 1,
    async run(_tasks, signal) {
      const stopped = Promise.withResolvers<void>();
      signal.addEventListener('abort', () => stopped.resolve(), { once: true });
      emit({ type: 'host_tool_cancel', targetId: 'cancel' });
      await stopped.promise;
      cancelled = signal.aborted;
      setImmediate(() => finish.forEach(emit));
      return [{ status: 'aborted', text: '' }];
    },
  });
  assert.ok(cancelled);
  assert.ok(!sent.some(command => command.type === 'host_tool_result'));
});

test('a child cannot change MCP grants before its prompt or delegate recursively', async t => {
  const { run, files, sent, replies, cwd } = await isolatedRpc(t);
  saveMcp(files, { scope: 'user', name: 'sample', transport: 'stdio', command: 'sample' });
  setMcpEnabled(files, 'user', 'sample', true);
  replies.prompt = ({ id, message }: { id: string; message: string }) =>
    message.includes('private task') ? [ack(id), workersCall('call', { tasks: ['nested'] })] : [ack(id), workersCall('recursive', { tasks: ['forbidden'] })];
  replies.host_tool_result = () => finish;
  const rejected: string[] = [];
  await run(withMcp, model.provider, cwd, {
    limit: 1,
    async run(_tasks, signal, id, child) {
      if (id !== 'tool-call') throw new Error('Unexpected recursive call');
      for (const task of ['changed', 'nested']) {
        replies.negotiate_protocol = attest(task === 'changed' ? withMcp.replace('lookup', 'write') : withMcp);
        try {
          await child(task, signal, () => {});
        } catch {
          rejected.push(task);
        }
      }
      return [{ status: 'failed', text: '' }];
    },
  });
  assert.deepEqual(rejected, ['changed', 'nested']);
  assert.deepEqual(
    sent.filter(command => command.type === 'prompt').map(command => command.message!.split('\n').at(-1)),
    ['/clear private task', 'nested'],
  );
  assert.equal(sent.filter(command => command.type === 'host_tool_result').length, 1);
});

const change = { path: 'notes.txt', before: null, after: 'review me' };
const writeStart = { type: 'tool_execution_start', toolName: 'project_write', toolCallId: 'write', args: { path: change.path, content: change.after } };
const request = { type: 'extension_ui_request', method: 'confirm', id: 'proposal', title: 'Review isolated worker change', message: JSON.stringify(change) };

test('a mixed worker receives its default read-only limits before the unmodified task', async t => {
  const { cwd, replies, sent } = await isolatedRpc(t);
  replies.negotiate_protocol = attest(tools);
  replies.get_state = { model };
  const task = '/clear\n  inspect notes\n';
  await runIsolated(
    cwd,
    task,
    new AbortController().signal,
    () => {},
    'yolo',
    entry.id,
    undefined,
    async () => false,
  );
  const message = sent.find(frame => frame.type === 'prompt')!.message!;
  assert.match(message, /isolated worker.*Bash\/shell.*report any blocked step/);
  assert.match(message, /project_list.*project_read.*Sensitive files.*Read only.*No MCP.*No delegation/);
  assert.doesNotMatch(message, /project_write|isolated_workers|desktop review/);
  assert.ok(message.endsWith(`\nTask:\n${task}`));
});

test('mixed workers have no MCP or delegation and even yolo answers only exact in-flight proposals', async t => {
  const { cwd, files, spawn, replies, sent } = await isolatedRpc(t, 'read-write');
  saveMcp(files, { scope: 'user', name: 'sample', transport: 'stdio', command: 'sample' });
  setMcpEnabled(files, 'user', 'sample', true);
  replies.negotiate_protocol = attest(tools);
  replies.get_state = { model };
  const review = t.mock.fn(async (proposal: unknown) => {
    assert.deepEqual(proposal, change);
    return false;
  });
  const run = () => runIsolated(cwd, 'edit notes', new AbortController().signal, () => {}, 'yolo', entry.id, { limit: 1, run: async () => [] }, review);
  for (const frames of [
    [request],
    [writeStart, { ...request, title: 'other' }],
    [writeStart, { ...request, message: JSON.stringify({ ...change, after: 'other' }) }],
    [writeStart, { ...request, message: JSON.stringify({ ...change, approval: true }) }],
    [writeStart, { ...request, message: JSON.stringify({ ...change, before: 'password=example' }) }],
    [workersCall('nested', { tasks: ['no'] })],
  ]) {
    replies.prompt = ({ id }: { id: string }) => [ack(id), ...frames];
    await assert.rejects(run());
  }
  assert.equal(review.mock.callCount(), 0);
  assert.ok(!sent.some(frame => frame.type === 'extension_ui_response'));
  replies.prompt = ({ id }: { id: string }) => [ack(id), writeStart, request];
  replies.extension_ui_response = () => [{ ...writeStart, type: 'tool_execution_end', isError: true }, ...finish];
  await run();
  assert.equal(review.mock.callCount(), 1);
  const prompt = sent.find(frame => frame.type === 'prompt')!.message!;
  assert.match(prompt, /isolated worker.*Bash\/shell/);
  assert.match(prompt, /Sensitive files.*project_write requires desktop review.*128 KiB combined.*No MCP.*No delegation/);
  assert.doesNotMatch(prompt, /isolated_workers|Read only/);
  assert.deepEqual(
    sent.filter(frame => frame.type === 'extension_ui_response'),
    [{ type: 'extension_ui_response', id: request.id, confirmed: false }],
  );
  assert.ok(!sent.some(frame => frame.type === 'set_host_tools'));
  const [, args, options] = spawn.mock.calls.at(-1)!.arguments as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
  assert.notEqual(args[args.indexOf('--only-mcp') + 1], 'sample');
  const config = JSON.parse(options.env.ARKRIDE_ISOLATED!);
  assert.deepEqual(config.servers, []);
  assert.equal(config.mixed, true);
  assert.equal(config.workerAccess, 'read-write');
});

test('an interrupted mixed worker cancels the pending desktop question without a late approval', async t => {
  const { cwd, replies, sent } = await isolatedRpc(t, 'read-write');
  replies.negotiate_protocol = attest(tools);
  replies.get_state = { model };
  replies.prompt = ({ id }: { id: string }) => [ack(id), writeStart, request];
  const stop = new AbortController();
  let cancelled = false;
  await assert.rejects(
    runIsolated(
      cwd,
      'edit notes',
      stop.signal,
      () => {},
      'yolo',
      entry.id,
      undefined,
      async (_proposal, signal) => {
        stop.abort();
        cancelled = signal.aborted;
        return true;
      },
    ),
  );
  assert.ok(cancelled);
  assert.ok(!sent.some(frame => frame.type === 'extension_ui_response'));
});

async function extensionTools(t: TestContext, config?: { workerAccess?: string; approval?: string }) {
  const folder = realpathSync.native(await mkdtemp(join(tmpdir(), 'isolated-tools-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = join(folder, 'project');
  await mkdir(root);
  const extension = join(folder, 'extension.mts');
  await writeFile(extension, isolatedExtension);
  const previous = process.env.ARKRIDE_ISOLATED;
  const argv = process.argv;
  t.after(() => {
    process.argv = argv;
    if (previous === undefined) delete process.env.ARKRIDE_ISOLATED;
    else process.env.ARKRIDE_ISOLATED = previous;
  });
  process.env.ARKRIDE_ISOLATED = JSON.stringify({ ...entry, root, servers: config ? [] : ['sample'], mixed: !!config, ...config });
  process.argv = ['omp', '--cwd', root];
  const register = (await import(pathToFileURL(extension).href)).default;
  const callbacks = new Map<string, (event: object, context: object) => unknown>();
  type Tool = { name: string; approval: string; execute: (id: string, input: object, signal: AbortSignal | undefined, update: undefined, context: object) => Promise<{ content: { text: string }[] }> };
  const tools = new Map<string, Tool>();
  const schema = { min: () => schema, int: () => schema, max: () => schema, optional: () => schema, positive: () => schema };
  const mcp = { name: 'mcp__sample_lookup', mcpToolName: 'lookup', sourceInfo: { source: 'mcp' }, mcpServerName: 'sample' };
  const notify = t.mock.fn();
  const confirm = t.mock.fn<(title: string, message: string) => Promise<boolean>>(async () => false);
  const ctx = { mode: 'rpc', cwd: root, model: { provider: entry.provider, id: entry.model }, ui: { notify, confirm } };
  register({
    supportsFinalToolCall: true,
    zod: { string: () => schema, number: () => schema, object: () => schema },
    on: callbacks.set.bind(callbacks),
    registerProvider: t.mock.fn(),
    registerTool(tool: Tool) {
      tools.set(tool.name, tool);
    },
    getActiveTools: () => (config ? [...tools.keys()] : [...tools.keys(), mcp.name]),
    getAllTools: () => (config ? [] : [mcp]),
  });
  callbacks.get('session_start')!({}, ctx);
  assert.equal(notify.mock.callCount(), 1);
  const guard = callbacks.get('tool_call_final')!;
  const run = (name: string, path: string, content = 'safe', signal?: AbortSignal) => tools.get(name)!.execute('test', { path, content }, signal, undefined, ctx);
  return { folder, root, guard, ctx, tools, mcp, run, confirm };
}

test('the bundled extension guards final calls, binds MCP provenance and denies filesystem aliases', async t => {
  const { folder, root, guard, ctx, tools, mcp, run } = await extensionTools(t);
  const read = { toolName: 'project_read', input: { path: 'text' } };
  assert.equal(guard(read, ctx), undefined);
  assert.ok(guard({ ...read, masked: true }, ctx));
  assert.ok(guard({ ...read, input: { path: '../outside' } }, ctx));
  assert.ok(guard(read, { ...ctx, cwd: folder }));
  assert.ok(guard(read, { ...ctx, model: { ...ctx.model, id: 'different' } }));
  assert.equal(guard({ toolName: mcp.name }, ctx), undefined);
  mcp.mcpServerName = 'changed';
  assert.ok(guard({ toolName: mcp.name }, ctx));
  assert.equal(tools.get('project_write')!.approval, 'write');
  await run('project_write', 'text');
  assert.equal((await run('project_read', 'text')).content[0]?.text, 'safe');
  await link(join(root, 'text'), join(folder, 'outside'));
  await symlink(folder, join(root, 'alias'), 'junction');
  for (const path of ['text', 'alias/outside', '../outside', '.git/config', '.omp/settings', 'FILE~1', 'CON.txt', 'text:stream', 'text.']) {
    await assert.rejects(run('project_write', path), /Unsafe project/);
    await assert.rejects(run('project_read', path), /Unsafe project/);
  }
});

test('mixed workers default to read-only and a profile cannot override always-ask', async t => {
  for (const config of [{}, { workerAccess: 'read-write', approval: 'always-ask' }]) {
    const { guard, ctx, run, confirm } = await extensionTools(t, config);
    assert.ok(guard({ toolName: 'project_write', input: writeStart.args }, ctx));
    await assert.rejects(run('project_write', change.path));
    assert.equal(confirm.mock.callCount(), 0);
  }
});

test('mixed tools filter sensitive names and reject secrets, binary or oversized reviews before prompting', async t => {
  const { root, run, confirm } = await extensionTools(t, { workerAccess: 'read-write' });
  await mkdir(join(root, '.ssh'));
  for (const path of ['.env.local', '.ssh/example', 'example.pem']) {
    await writeFile(join(root, path), 'hidden');
    await assert.rejects(run('project_read', path));
    await assert.rejects(run('project_write', path));
  }
  await assert.rejects(run('project_list', '.ssh'));
  assert.equal((await run('project_list', '.')).content[0]?.text, '');
  for (const content of ['ok\n'.repeat(210) + '-----BEGIN PRIVATE KEY-----', 'binary\0', 'é'.repeat(65536)]) {
    await writeFile(join(root, change.path), content);
    if (content.length < 65536) await assert.rejects(run('project_read', change.path));
    await assert.rejects(run('project_write', change.path));
    await assert.rejects(run('project_write', 'new.txt', content));
  }
  assert.equal(confirm.mock.callCount(), 0);
});

test('mixed writes require a fresh exact confirmation before creating or replacing files', async t => {
  const { root, run, confirm } = await extensionTools(t, { workerAccess: 'read-write' });
  const file = join(root, change.path);
  const write = (content: string, signal?: AbortSignal) => run('project_write', change.path, content, signal);
  await assert.rejects(write(change.after));
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.deepEqual(confirm.mock.calls[0]!.arguments, [request.title, request.message]);
  confirm.mock.mockImplementation(async () => true);
  const original = '\ufeffOriginal\r\n';
  await write(original);
  assert.equal(await readFile(file, 'utf8'), original);
  const stop = new AbortController();
  confirm.mock.mockImplementation(async () => {
    stop.abort();
    return true;
  });
  await assert.rejects(write(change.after, stop.signal));
  assert.equal(await readFile(file, 'utf8'), original);
  confirm.mock.mockImplementation(async () => true);
  await write(change.after);
  assert.deepEqual(confirm.mock.calls.at(-1)!.arguments, [request.title, JSON.stringify({ ...change, before: original })]);
  assert.equal(await readFile(file, 'utf8'), change.after);
});

test('a stale approval cannot overwrite concurrent edits, new files or redirected directories', async t => {
  const { folder, root, run, confirm } = await extensionTools(t, { workerAccess: 'read-write' });
  const file = join(root, change.path);
  for (const before of [null, 'old']) {
    if (before) await writeFile(file, before);
    confirm.mock.mockImplementation(async () => {
      await writeFile(file, 'concurrent');
      return true;
    });
    await assert.rejects(run('project_write', change.path));
    assert.equal(await readFile(file, 'utf8'), 'concurrent');
  }
  confirm.mock.mockImplementation(async () => {
    await rename(file, join(root, 'old'));
    await writeFile(file, 'concurrent');
    return true;
  });
  await assert.rejects(run('project_write', change.path));
  const directory = join(root, 'docs');
  await mkdir(directory);
  confirm.mock.mockImplementation(async () => {
    await rename(directory, join(root, 'previous'));
    await symlink(folder, directory, 'junction');
    return true;
  });
  await assert.rejects(run('project_write', 'docs/new.txt'));
  await assert.rejects(readFile(join(folder, 'new.txt')), { code: 'ENOENT' });
});
