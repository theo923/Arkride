import { writeFileSync } from 'node:fs';
import { ISOLATED_PROVIDER } from '../shared/isolated.ts';
import { MAX_WORKERS } from '../shared/limits.ts';
import { SANDBOX_TOOL, SANDBOX_TOOLS } from './networkSandbox.ts';
import { ISOLATED_TOOL, RELAY_PREFIX, TEST_COST, TOOL_USE } from './prompt.ts';

/**
 * An omp extension that holds the orchestrator to its worker budget, `MAX_WORKERS` new ones for each message of the
 * user, and keeps workers on the models the user picked. The orchestrator names one per task; this catches a spawn
 * that names none, which omp would otherwise run on the agent's own or the spawner's model. Reviewers keep the
 * orchestrator's model. A follow-up to an existing worker is no spawn, so it costs nothing.
 * With each message of the user it tells the orchestrator which workers are idle, from the `roster` file Arkride keeps.
 */
const extension = (pool: string[], roster: string | null, browser: boolean, sandbox: boolean) => String.raw`import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const allowed = ${sandbox ? JSON.stringify([...SANDBOX_TOOLS, SANDBOX_TOOL.name, 'browser_tab']) : 'null'};
// Keep writes away from launch configuration and links to files outside the project.
function projectFile(path, cwd) {
  if (!cwd || typeof path !== 'string' || !path || /^[~[\\/]/.test(path) || /[":]/.test(path)) return false;
  for (const part of path.split(/[\\/]/)) {
    if (/^(?:\.\.|\.git|\.omp)[ .]*$/i.test(part)) return false;
    cwd = join(cwd, part);
    if (lstatSync(cwd, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}
function outsideSandbox(name, agent, input, cwd) {
  if (!allowed) return false;
  if (!allowed.includes(name) || (name === '${SANDBOX_TOOL.name}' && agent.kind !== 'main')) return true;
  if (!input || !['read', 'write', 'grep', 'glob', 'edit'].includes(name)) return false;
  if (name === 'write') return !/^agent:\/\/[\w.-]+$/.test(input.path) && !projectFile(input.path, cwd);
  if (name === 'edit') {
    const patch = typeof input === 'string' ? input : input.input;
    if (typeof patch !== 'string') return true;
    let found = false;
    for (const [, path] of patch.matchAll(/^(?:@@:open|\*\*\* Update File:)\s+(.+)$/gm)) {
      if (!projectFile(path.trim(), cwd)) return true;
      found = true;
    }
    return !found;
  }
  // File tools can also address remote resources and network shares.
  const path = input.path;
  return typeof path === 'string' && /(?:^|[;\s])!?(?:[\\/]{2}|(?!(?:agent|history|help|skill|local|omp|session|git):\/\/)[\w+-]+:\/\/)/i.test(path);
}

const POOL = ${JSON.stringify(pool)};
const ROSTER = ${JSON.stringify(roster)};
const model = selector => selector?.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, '');
const models = new Set(POOL.map(model));

function omittedTools(agent) {
  if (agent.kind === 'main' && ROSTER !== null) return ['edit', 'ast_edit', 'eval'];
  if (agent.kind !== 'sub') return [];
  switch (agent.name?.toLowerCase()) {
    case 'sonic': return ['eval'];
    case 'reviewer': return ['edit', 'ast_edit', 'write', 'eval'];
    case 'scout':
    case 'security-reviewer': return ['edit', 'ast_edit', 'write', 'eval', 'bash'];
    default: return [];
  }
}

function restrictedWorker(name, agent) {
  return name === '${ISOLATED_TOOL.name}' && (!${browser} || agent.kind !== 'main');
}

function webTool(name, agent) {
  if (name === 'browser_tab') return !${browser} || agent.kind !== 'main';
  return /(?:^|[_-])(?:browser(?:base|less)?|playwright|puppeteer|selenium|chrome|cdp|firecrawl|tavily|web[_-]?(?:search|fetch|browse|crawl|scrape)|(?:fetch|open|read)[_-]?url)(?:[_-]|$)/i.test(name)
    || /^(?:mcp[_-]+.*[_-]+)?fetch$/i.test(name);
}

// omp accepts host:port/ as a URL; without the slash file.ts:123 is a line selector.
const webPath = /(?:^|[;\s])!?(?:(?:https?|wss?|ftp):\/\/|www\.|(?:[\w.-]+|\[[\da-f:]+\]):\d+\/)/i;
const remote = /(?:https?|wss?|ftp):\/\/|\bwww\.|(?:\b[\w.-]{1,253}|\[[\da-f:]+\]):\d+\//i;

// Catch direct clients, not arbitrary programs: a tool hook isn't a network sandbox.
const client = /(?:^|[;&|('"\\/]|(?:sudo|command|env)\s+)\s*(?:curl|wget2?|httpie|aria2c|nc|ncat|netcat|socat|invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer)(?:\.exe)?(?=\s|['";&|)]|$)/im;
const automation = /\b(?:npx\s+|import\s+|from\s+|require\(['"]|import\(['"])(?:@?playwright|puppeteer|selenium)\b/i;
const request = /\b(?:fetch|(?:requests|httpx|axios|https?|urllib\.request)\.(?:get|post|request|urlopen)|urlopen|browser\.open|tool\.web_search|WebSocket|XMLHttpRequest|socket\.create_connection)\s*\(/i;
const transport = /\/dev\/(?:tcp|udp)\/|(?:node:|require\(['"]|from\s+['"])(?:https?|net|tls|dgram|undici)['"]|\b(?:import|from)\s+(?:socket|http\.client|urllib\.request|requests|httpx|aiohttp)\b|System\.Net\.(?:WebClient|Http|Sockets|WebRequest)/i;
const urlCommand = /\b(?:open|start|xdg-open|chrome|chromium|msedge|firefox|cat|read|https?(?=\s)|curl|wget|certutil|bitsadmin|python[\d.]*|node|bun|deno|ruby|perl|php|pwsh|powershell|osascript|mcp[_-][\w-]+)\b/i;

function remoteArgument(value) {
  if (typeof value === 'string') return remote.test(value);
  if (value && typeof value === 'object') {
    for (const key in value) if (remoteArgument(value[key])) return true;
  }
  return false;
}

function webAccess(name, input, agent) {
  if (webTool(name, agent)) return true;
  if (['read', 'grep', 'glob'].includes(name)) return webPath.test(input.path) || (/^mcp:\/\//i.test(input.path) && remote.test(input.path));
  if (/^mcp[_-]/i.test(name)) return remoteArgument(input);
  const code = name === 'bash' || name === '${SANDBOX_TOOL.name}' ? input.command : name === 'eval' ? input.code : '';
  if (!code) return false;
  if (client.test(code) || automation.test(code) || request.test(code) || transport.test(code)) return true;
  if (/\bo2ctl\s+mcp\s+mount\b/i.test(code) && (remote.test(code) || /\b(?:playwright|puppeteer|browser|fetch|firecrawl)\b/i.test(code))) return true;
  if (remote.test(code) && (name === 'eval' || urlCommand.test(code) || /[<>]/.test(code))) return true;
  for (const [tool] of code.matchAll(/\bmcp[_-]+[\w-]+/gi)) if (webTool(tool, agent)) return true;
  return false;
}

// Lookups and mechanical edits need neither the skill list nor the URL reference (still at help://read/urls), which every request repeats.
const trim = text => text
  .replace(/^Matching skill → MUST read skill:\/\/<name> first\.\n<skills>\n[\s\S]*?^<\/skills>\n?/m, '')
  .replace(/^# Internal URLs\n[\s\S]*?(?=^# Tool Inventory$)/m, '');

// Task workers still need skills. Leave unfamiliar sections and interleaved instructions intact.
const taskUrls = '# Internal URLs\nSee help://read/urls. Read skill://<name> for instructions. Write agent://<id> to message; read for results, agent://peers for roster. local://<N>.log: spilled output; proc://<id>: job status/output.\n\n';
const reference = /^# Internal URLs\r?\nMost FS\/bash tools resolve these; [^\r\n]*help:\/\/read\/urls\.\r?\n(?:(?:- (?:skill|agent|history|session|local|proc|ssh|issue|git|mcp|omp):\/\/|local:\/\/<N>\.log:|(?:- )?For yourself or a live child you spawned,)[^\r\n]*\r?\n|\r?\n)+(?=^# Tool Inventory$)/m;
function trimTask(text) {
  return text.replace(reference, section =>
    section.length > taskUrls.length && ['skill', 'agent', 'local', 'proc'].every(scheme => section.includes('- ' + scheme + '://'))
      ? taskUrls : section);
}

function workerPrompt(role, prompt) {
  const shorten = role === 'task' ? trimTask : ['scout', 'sonic'].includes(role) ? trim : undefined;
  if (!shorten) return;
  const systemPrompt = Array.isArray(prompt) ? prompt.map(shorten) : shorten(prompt);
  if (role === 'task' && (Array.isArray(prompt) ? prompt.every((block, i) => block === systemPrompt[i]) : prompt === systemPrompt)) return;
  return { systemPrompt };
}

// Past its prompt cache a worker's context is paid in full again, and a large one costs on every request.
function advice(thousands, minutes) {
  if (minutes > 60 && thousands > 20) return ', start a new one';
  return thousands > 35 ? ', start a new one if little needs rereading' : '';
}

function idleWorkers() {
  let workers;
  try {
    workers = JSON.parse(readFileSync(ROSTER, 'utf8'));
  } catch {
    return; // Missing, or being written right now.
  }
  if (!workers.length) return;
  const list = workers.map(({ id, role, contextTokens, endedAt }) => {
    const thousands = Math.round(contextTokens / 1000);
    const minutes = Math.round((Date.now() - endedAt) / 60000);
    return id + ' (' + role + ') ' + thousands + 'K context, idle ' + minutes + ' min' + advice(thousands, minutes);
  });
  return { message: { customType: 'arkride-workers', display: false, content: 'Idle workers: ' + list.join('; ') } };
}

export default function (pi) {
  let spawned = 0;
  let briefed = false;
  pi.on('session_start', async (_event, ctx) => {
    // Keep omp's narrower permissions, host tools and custom agents intact.
    const omit = omittedTools(ctx.agent);
    const active = pi.getActiveTools();
    const keep = active.filter(name => !omit.includes(name) && !restrictedWorker(name, ctx.agent) && !outsideSandbox(name, ctx.agent) && !webTool(name, ctx.agent));
    if (keep.length !== active.length) await pi.setActiveTools(keep);
  });
  pi.on('before_agent_start', ({ systemPrompt, prompt, reason }, ctx) => {
    if (ROSTER === null) return;
    if (ctx.agent.kind === 'main') {
      if (reason === 'revive' || prompt.startsWith(${JSON.stringify(RELAY_PREFIX)}) || prompt.startsWith('/')) return;
      return idleWorkers();
    }
    if (ctx.agent.kind !== 'sub') return;
    // An override lasts until the next prompt, so it is given every time; the brief stays in the transcript.
    const override = workerPrompt(ctx.agent.name?.toLowerCase(), systemPrompt);
    if (briefed) return override;
    briefed = true;
    return { ...override, message: {
      customType: 'arkride-worker-brief',
      display: false,
      content: 'Arkride worker: Follow assigned design/files. Tell parent blockers and minimal proposed changes. Coordinate shared interfaces briefly via write agent://<name> if available. No spawning. Long multistep work: keep your todo list current, adding discoveries. Without the todo tool, end regular calls’ concise i intent with ": Progress: N%" (e.g. "Checking layout: Progress: 35%"). Estimate whole assignment completion 0–100; lower if scope grows. Never call tools just for progress. Implementers write tests; parent runs them. ' + ${JSON.stringify(TEST_COST)} + ' ' + ${JSON.stringify(TOOL_USE)} + ' Do assigned app checks. One concise final: paths, changed symbols, test targets, blockers, direct user changes and relevant evidence. Logs/diffs only if requested as deliverables.',
    } };
  });
  pi.on('input', ({ text }) => {
    // Arkride passing a message on to a worker is not a new task.
    if (!text.startsWith(${JSON.stringify(RELAY_PREFIX)}) && !text.startsWith('/')) spawned = 0;
  });
  pi.on('tool_call', ({ toolName, input }, ctx) => {
    if (restrictedWorker(toolName, ctx.agent)) return { block: true, reason: 'Only the orchestrator may start an isolated worker.' };
    if (outsideSandbox(toolName, ctx.agent, input, ctx.cwd)) {
      return { block: true, reason: 'Network sandbox: use relative project files (no links or configuration directories), or ask the main agent to run sandbox_command.' };
    }
    if (webAccess(toolName, input, ctx.agent)) {
      return { block: true, reason: 'Only the main agent may access webpages, through Arkride browser_tab. If unavailable, stop and report it.' };
    }
    if (ROSTER === null || ctx.agent.kind !== 'main') return;
    if (toolName === 'task' && input.tasks?.length > 1 && input.wake === undefined) {
      return { input: { ...input, wake: 'all' } };
    }
    if (!['read', 'grep', 'glob'].includes(toolName)) return;
    // A path list may mix files, the roster, self history and worker transcripts.
    if (typeof input.path !== 'string') return;
    for (const [, id] of input.path.matchAll(/(?:^|[;\s])!?history:\/\/([^/?#:\s;]+)/gi)) {
      if (id === 'Main' || id === 'current') continue;
      return { block: true, reason: 'Never fetch worker history. Use the delivered final reply or ask that worker for clarification.' };
    }
  });
  pi.on('before_subagent_spawn', ({ agent, patterns }) => {
    if (patterns.some(pattern => ${ISOLATED_PROVIDER}.test(pattern))) return { block: true, reason: 'Isolated providers are not native worker models.' };
    if (spawned >= ${MAX_WORKERS}) {
      return { block: true, reason: 'This task has used its ${MAX_WORKERS} new workers. Send the work to an existing one with write agent://<id>.' };
    }
    spawned++;
    if (!POOL.length || agent === 'reviewer' || agent === 'security-reviewer' || models.has(model(patterns[0]))) return;
    return { model: POOL[0] };
  });
}
`;

/** Solo sessions (null roster) keep the web policy without the orchestrator's tool restrictions. */
export function workerPoolArgs(file: string, pool: string[], roster: string | null, browser = true, sandbox = false) {
  writeFileSync(file, extension(pool, roster, browser, sandbox));
  return ['-e', file];
}
