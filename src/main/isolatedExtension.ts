import { containsSecret, sensitiveFile } from './isolatedPolicy.ts';

export const reviewTitle = 'Review isolated worker change';
export const reviewLimit = 128 * 1024;

// Pass dependencies explicitly: the production bundler can rename module bindings.
function reviewPolicy(secret: typeof containsSecret, sensitive: typeof sensitiveFile, limit: number) {
  return (path: string, before: string | null, after: string) =>
    Buffer.byteLength(path) + Buffer.byteLength(before ?? '') + Buffer.byteLength(after) <= limit &&
    path.split(/[\\/]/).every(name => name && !/[.: ]$|[:$%{}<>"|?*\x00-\x1f]|^~|~\d/.test(name) && !sensitive(name) && !secret(name)) &&
    [path, before ?? '', after].every(value => value.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) && !secret(value));
}

export const reviewable = reviewPolicy(containsSecret, sensitiveFile, reviewLimit);

// Only trusted, self-contained policy functions are embedded. Profile configuration stays data.
export const isolatedExtension = String.raw`import { closeSync, fstatSync, ftruncateSync, lstatSync, openSync, readSync, realpathSync, writeFileSync, type BigIntStats } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';

const containsSecret = ${containsSecret.toString()};
const sensitiveFile = ${sensitiveFile.toString()};
const reviewLimit = ${reviewLimit};
const reviewable = (${reviewPolicy.toString()})(containsSecret, sensitiveFile, reviewLimit);
const { root, provider, model, modelName, baseUrl, command, reasoning, servers, approval, delegationLimit, mixed, workerAccess } = JSON.parse(process.env.ARKRIDE_ISOLATED ?? '{}');
const readOnly = approval === 'always-ask' || (mixed && workerAccess !== 'read-write');
delete process.env.ARKRIDE_ISOLATED;
const allowed = ['project_list', 'project_read', 'project_write'];
type McpGrant = { name: string; server: string };

const host = 'isolated_workers';
const delegates = !mixed && Number.isInteger(delegationLimit) && delegationLimit > 0;

function activeMcp(pi: ExtensionAPI, servers: string[], registered = false) {
  const names = new Set(pi.getActiveTools());
  for (const fileTool of allowed) if (!names.delete(fileTool)) return;
  if (registered && !names.delete(host)) return;
  const mcp: McpGrant[] = [];
  for (const tool of pi.getAllTools()) {
    if (tool.sourceInfo?.source !== 'mcp') continue;
    const server = tool.mcpServerName;
    if (!server || !servers.includes(server) || !tool.mcpToolName || !names.delete(tool.name)) return;
    mcp.push({ name: tool.name, server });
  }
  if (names.size || servers.some(server => !mcp.some(tool => tool.server === server))) return;
  return mcp;
}

function isRoot(path: string) {
  return isAbsolute(path) && realpathSync.native(path) === root;
}

function targetsProject() {
  try {
    if (!isRoot(root)) return false;
    const flags = process.argv.filter(arg => arg === '--cwd' || arg.startsWith('--cwd='));
    if (!flags.length) return isRoot(process.cwd());
    if (flags.length !== 1 || flags[0] !== '--cwd') return false;
    return isRoot(process.argv[process.argv.indexOf('--cwd') + 1]);
  } catch {
    return false;
  }
}

function projectPath(path: unknown) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path)
    && !/[:$%{}<>\x00-\x1f]|^[/\\~]|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path);
}

export default function isolated(pi: ExtensionAPI) {
  if (!pi.supportsFinalToolCall) return;
  const enabled = targetsProject();

  let verified: McpGrant[] | undefined;
  pi.on('session_start', (_, ctx) => {
    verified = undefined;
    if (!enabled || ctx.mode !== 'rpc' || !isRoot(ctx.cwd)) return;
    if (!Array.isArray(servers) || (mixed && servers.length) || !servers.every(s => typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(s))) return;
    verified = activeMcp(pi, servers);
    if (verified) {
      const extra = verified.length ? '\nMCP: ' + JSON.stringify(verified) : '';
      ctx.ui.notify('Isolated tools: ' + allowed.join(', ') + extra, 'info');
    }
  });
  function guard(event: { toolName: string; masked?: boolean; input: unknown }, ctx: { cwd: string; model?: { provider: string; id: string } }) {
    try {
      const expected = verified;
      if (expected && !event.masked && ctx.model?.provider === provider && ctx.model.id === model && isRoot(ctx.cwd)) {
        const current = activeMcp(pi, servers, delegates);
        if (!current || current.length !== expected.length || current.some((tool, i) =>
          tool.name !== expected[i].name || tool.server !== expected[i].server)) throw new Error('Tool set changed');
        if (current.some(tool => tool.name === event.toolName)) return;
        if (!event.input || typeof event.input !== 'object' || Array.isArray(event.input)) throw new TypeError('Invalid tool input');
        if (delegates && event.toolName === host) {
          const { tasks } = event.input as { tasks?: unknown };
          if (Object.keys(event.input).length === 1 && Array.isArray(tasks) && tasks.length > 0 && tasks.length <= delegationLimit &&
            tasks.every(task => typeof task === 'string' && task.length <= 8192 && task.trim() && !task.includes('\0'))) return;
        }
        if (!allowed.includes(event.toolName) || (readOnly && event.toolName === 'project_write')) throw new Error('Tool not allowed');
        const { path, content } = event.input as { path?: unknown; content?: unknown };
        if (mixed && typeof path === 'string' && !(event.toolName === 'project_list' && path === '.')) {
          if (!path.split(/[\\/]/).every(allowedName) || containsSecret(path)) deny();
          if (event.toolName === 'project_write' && (typeof content !== 'string' || !reviewable(path, null, content))) deny();
        }
        if (projectPath(path) || (event.toolName === 'project_list' && path === undefined)) return;
      }
    } catch {
      // A missing or unresolvable working directory must never grant access.
    }
    const reason = mixed
      ? (readOnly ? 'Read-only access to non-sensitive project files only.' : 'Use only non-sensitive project files. Each write requires desktop review (128 KiB combined).')
      : 'Only verified project files and explicitly granted MCP tools are permitted.';
    return { block: true as const, reason };
  }
  pi.on('tool_call', guard);
  pi.on('tool_call_final', guard);
  if (!enabled) return;
  registerFiles(pi, root);
  pi.registerProvider(provider, {
    baseUrl,
    apiKey: command,
    api: 'openai-completions',
    models: [{
      id: model,
      name: modelName,
      input: ['text'],
      contextWindow: 131072,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: !!reasoning,
      compat: {
        maxTokensField: 'max_tokens',
        supportsDeveloperRole: false,
        supportsStore: false,
        supportsReasoningEffort: !!reasoning,
        ...(reasoning ? {
          reasoningContentField: 'reasoning_content',
          requiresReasoningContentForToolCalls: true,
          thinkingFormat: 'openai',
          reasoningDisableMode: 'zai-thinking-disabled',
        } : {}),
      },
    }],
  });
}

const canonical = realpathSync.native;
const maxBytes = 4 * 1024 * 1024;
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;

function allowedName(name: string) {
  return name !== '' && !/[<>:"|?*\x00-\x1f]|[. ]$|^~|~\d/i.test(name)
    && !/^\.(git|omp)$/i.test(name) && !device.test(name)
    && (!mixed || (!sensitiveFile(name) && !containsSecret(name)));
}

function deny(): never { throw new Error('Unsafe project path or file type'); }
function text(value: string) { return { content: [{ type: 'text' as const, text: value }], details: {} }; }

function registerFiles(pi: ExtensionAPI, root: string) {
  const base = resolve(root);
  const z = pi.zod;
  const path = z.string().min(1);

  async function locate(cwd: string, input: string, mode: 'list' | 'read' | 'write', parents?: BigIntStats[]) {
    if (canonical(cwd) !== base || canonical(base) !== base || (mixed && (!projectPath(input) || containsSecret(input)))) deny();
    if (parents) parents.push(lstatSync(base, { bigint: true }));
    if (mode === 'list' && input === '.') return { file: base };
    const parts = input.split(/[\\/]/);
    if (!parts.every(allowedName)) deny();
    let file = base;
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      file = join(file, part);
      const stat = await lstat(file, { bigint: true }).catch(error => {
        if (last && mode === 'write' && error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!stat) return { file };
      // Exact canonical spelling also excludes short-name and case aliases.
      if (stat.isSymbolicLink() || canonical(file) !== file) deny();
      if (last && mode !== 'list') {
        if (!stat.isFile() || stat.nlink !== 1n) deny();
        return { file, stat };
      }
      if (!stat.isDirectory()) deny();
      parents?.push(stat);
    }
    return { file };
  }

  async function openFile(cwd: string, input: string, write: boolean) {
    const { file, stat } = await locate(cwd, input, write ? 'write' : 'read');
    const handle = await open(file, write ? (stat ? 'r+' : 'wx') : 'r');
    try {
      const actual = await handle.stat({ bigint: true });
      const expected = stat ?? await lstat(file, { bigint: true });
      if (!actual.isFile() || actual.nlink !== 1n || actual.ino === 0n || !expected.isFile()
        || actual.dev !== expected.dev || actual.ino !== expected.ino || canonical(file) !== file) deny();
      return { handle, size: actual.size };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  function same(a: BigIntStats, b: BigIntStats) {
    return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs;
  }

  // Reopen without truncating. Check the very descriptor we will write, with no
  // asynchronous gap between comparing the reviewed bytes and applying them.
  function checkedText(fd: number, file: string, expected: BigIntStats) {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || !same(stat, expected) || canonical(file) !== file || stat.size > reviewLimit) deny();
    const data = Buffer.allocUnsafe(Number(stat.size));
    if (data.length && readSync(fd, data, 0, data.length, 0) !== data.length) deny();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  }

  async function reviewedWrite(cwd: string, path: string, after: string, signal: AbortSignal | undefined, confirm: (message: string) => Promise<boolean>) {
    if (signal?.aborted || !reviewable(path, null, after)) deny();
    const parents: BigIntStats[] = [];
    const { file, stat } = await locate(cwd, path, 'write', parents);
    let before = null;
    if (stat) {
      const fd = openSync(file, 'r');
      try { before = checkedText(fd, file, stat); } finally { closeSync(fd); }
    }
    if (signal?.aborted || !reviewable(path, before, after)) deny();
    if (await confirm(JSON.stringify({ path, before, after })) !== true || signal?.aborted) deny();

    const current: BigIntStats[] = [];
    const next = await locate(cwd, path, 'write', current);
    if (signal?.aborted || next.file !== file || !parents.every((parent, i) => same(parent, current[i]))) deny();
    if (!stat) {
      if (next.stat) deny();
      const fd = openSync(file, 'wx');
      try {
        const created = fstatSync(fd, { bigint: true });
        if (!created.isFile() || created.nlink !== 1n || canonical(file) !== file || !same(created, lstatSync(file, { bigint: true }))) deny();
        writeFileSync(fd, after, 'utf8');
      } finally { closeSync(fd); }
    } else {
      if (!next.stat || !same(stat, next.stat) || stat.ctimeNs !== next.stat.ctimeNs) deny();
      const fd = openSync(file, 'r+');
      try {
        if (checkedText(fd, file, stat) !== before) deny();
        ftruncateSync(fd, 0);
        writeFileSync(fd, after, 'utf8');
      } finally { closeSync(fd); }
    }
    return text('Wrote ' + path);
  }

  pi.registerTool({
    name: 'project_list', label: 'List project directory',
    approval: 'read',
    description: 'List names in a project-relative directory. Use . for the root.',
    parameters: z.object({ path }),
    async execute(_id, params, _signal, _update, ctx) {
      const { file } = await locate(ctx.cwd, params.path, 'list');
      let names = '';
      for await (const entry of await opendir(file)) {
        if (!allowedName(entry.name) || !(entry.isDirectory() || entry.isFile())) continue;
        names += entry.name + (entry.isDirectory() ? '/\n' : '\n');
        if (names.length >= 65536) return text(names + '[listing truncated]');
      }
      return text(names);
    },
  });

  pi.registerTool({
    name: 'project_read', label: 'Read project text',
    approval: 'read',
    description: 'Read UTF-8 text up to 4 MiB. Line offset starts at 1; limit defaults to 200 (max 1000).',
    parameters: z.object({ path, offset: z.number().int().positive().optional(), limit: z.number().int().min(1).max(1000).optional() }),
    async execute(_id, { path, offset = 1, limit = 200 }, _signal, _update, ctx) {
      const { handle, size } = await openFile(ctx.cwd, path, false);
      try {
        if (size > maxBytes) throw new Error('File exceeds 4 MiB');
        const data = Buffer.allocUnsafe(Number(size));
        let used = 0;
        while (used < data.length) {
          const { bytesRead } = await handle.read(data, used, data.length - used, null);
          if (!bytesRead) break;
          used += bytesRead;
        }
        const bytes = data.subarray(0, used);
        if (bytes.includes(0)) throw new Error('Not text');
        if (mixed && containsSecret(new TextDecoder('utf-8', { fatal: true }).decode(bytes))) deny();
        let start = 0;
        for (let line = 1; line < offset; line++) {
          start = bytes.indexOf(10, start) + 1;
          if (!start) return text('');
        }
        let end = start;
        for (let i = 0; i < limit && end < used; i++) {
          const newline = bytes.indexOf(10, end);
          end = newline < 0 ? used : newline + 1;
          if (end - start > 65536) throw new Error('Page exceeds 64 KiB; reduce limit');
        }
        return text(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, end)));
      } finally { await handle.close(); }
    },
  });

  pi.registerTool({
    name: 'project_write', label: 'Write project text',
    approval: 'write',
    description: 'Create or replace a project-relative UTF-8 file in an existing directory (max 4 MiB).',
    parameters: z.object({ path, content: z.string() }),
    async execute(_id, { path, content }, _signal, _update, ctx) {
      if (readOnly) deny();
      if (mixed) return reviewedWrite(ctx.cwd, path, content, _signal, message => ctx.ui.confirm(${JSON.stringify(reviewTitle)}, message));
      if (content.includes('\0') || Buffer.byteLength(content) > maxBytes) throw new Error('Expected text up to 4 MiB');
      const { handle } = await openFile(ctx.cwd, path, true);
      try {
        await handle.truncate(0);
        await handle.writeFile(content, 'utf8');
        return text('Wrote ' + path);
      } finally { await handle.close(); }
    },
  });
}
`;
