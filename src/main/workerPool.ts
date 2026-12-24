import { writeFileSync } from 'node:fs';
import { MAX_WORKERS } from '../shared/limits.ts';
import { RELAY_PREFIX, TEST_COST, TOOL_USE } from './prompt.ts';

/**
 * An omp extension that holds the orchestrator to its worker budget, `MAX_WORKERS` new ones for each message of the
 * user, and keeps workers on the models the user picked. The orchestrator names one per task; this catches a spawn
 * that names none, which omp would otherwise run on the agent's own or the spawner's model. Reviewers keep the
 * orchestrator's model. A follow-up to an existing worker is no spawn, so it costs nothing.
 * With each message of the user it tells the orchestrator which workers are idle, from the `roster` file Arkride keeps.
 */
const extension = (pool: string[], roster: string) => String.raw`import { readFileSync } from 'node:fs';

const POOL = ${JSON.stringify(pool)};
const ROSTER = ${JSON.stringify(roster)};
const model = selector => selector?.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, '');
const models = new Set(POOL.map(model));

function omittedTools(agent) {
  if (agent.kind === 'main') return ['edit', 'ast_edit', 'eval'];
  if (agent.kind !== 'sub') return;
  switch (agent.name?.toLowerCase()) {
    case 'sonic': return ['eval', 'web_search'];
    case 'reviewer': return ['edit', 'ast_edit', 'write', 'eval'];
    case 'scout':
    case 'security-reviewer': return ['edit', 'ast_edit', 'write', 'eval', 'bash'];
  }
}

// Lookups and mechanical edits need neither the skill list nor the URL reference (still at help://read/urls), which every request repeats.
const trim = text => text
  .replace(/^Matching skill → MUST read skill:\/\/<name> first\.\n<skills>\n[\s\S]*?^<\/skills>\n?/m, '')
  .replace(/^# Internal URLs\n[\s\S]*?(?=^# Tool Inventory$)/m, '');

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
    if (!omit) return;
    const active = pi.getActiveTools();
    const keep = active.filter(name => !omit.includes(name));
    if (keep.length !== active.length) await pi.setActiveTools(keep);
  });
  pi.on('before_agent_start', ({ systemPrompt, prompt, reason }, ctx) => {
    if (ctx.agent.kind === 'main') {
      if (reason === 'revive' || prompt.startsWith(${JSON.stringify(RELAY_PREFIX)}) || prompt.startsWith('/')) return;
      return idleWorkers();
    }
    if (ctx.agent.kind !== 'sub') return;
    // An override lasts until the next prompt, so it is given every time; the brief stays in the transcript.
    const override = ['scout', 'sonic'].includes(ctx.agent.name?.toLowerCase())
      ? { systemPrompt: Array.isArray(systemPrompt) ? systemPrompt.map(trim) : trim(systemPrompt) }
      : undefined;
    if (briefed) return override;
    briefed = true;
    return { ...override, message: {
      customType: 'arkride-worker-brief',
      display: false,
      content: 'Arkride worker: Follow assigned design and files; flag blockers and propose minimal changes to parent. Coordinate shared interfaces briefly via write agent://<name> if available. No spawning. On long multistep work, when you have the todo tool, keep your own list current, adding work as you find it. On long work without it, end the concise i intent of your regular tool calls with ": Progress: N%" (as in "Checking layout: Progress: 35%"): your estimate, 0 to 100, of how much of your whole assignment is done, lower if you found more. Never call a tool only to report it. For implementation, write tests; parent runs them. ' + ${JSON.stringify(TEST_COST)} + ' ' + ${JSON.stringify(TOOL_USE)} + ' Do assigned app checks. Send one concise final: paths, changed symbols, test targets, blockers, direct user changes and relevant evidence. No logs or diffs unless requested as deliverables.',
    } };
  });
  pi.on('input', ({ text }) => {
    // Arkride passing a message on to a worker is not a new task.
    if (!text.startsWith(${JSON.stringify(RELAY_PREFIX)}) && !text.startsWith('/')) spawned = 0;
  });
  pi.on('tool_call', ({ toolName, input }, ctx) => {
    if (ctx.agent.kind !== 'main') return;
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
    if (spawned >= ${MAX_WORKERS}) {
      return { block: true, reason: 'This task has used its ${MAX_WORKERS} new workers. Send the work to an existing one with write agent://<id>.' };
    }
    spawned++;
    if (!POOL.length || agent === 'reviewer' || agent === 'security-reviewer' || models.has(model(patterns[0]))) return;
    return { model: POOL[0] };
  });
}
`;

/** Writes the extension for `pool`, a list of `provider/id[:level]` selectors, and returns omp's arguments for it. */
export function workerPoolArgs(file: string, pool: string[], roster: string) {
  writeFileSync(file, extension(pool, roster));
  return ['-e', file];
}
