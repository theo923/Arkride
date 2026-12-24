import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AgentMeta, TodoPhase } from '../shared/types.ts';
import { Transcript } from './transcript.ts';
import { isRateLimit } from './workerRecovery.ts';
import type { Entry, Message } from './wire.ts';

interface Loaded {
  meta: AgentMeta;
  transcript: Transcript;
  todos: TodoPhase[];
  /** An Open WebUI model wrote part of it. */
  webui: boolean;
  /** The context as of the last model reply; unknown before one and after the context was reduced. */
  contextTokens?: number;
}

/** Splits a worker's `provider/id:level` selector. */
export function splitSelector(selector: string): { model: string; thinking?: string } {
  const match = /^(.*):(off|minimal|low|medium|high|xhigh|max)$/.exec(selector);
  return match ? { model: match[1]!, thinking: match[2]! } : { model: selector };
}

/** Entries of the active branch, oldest first: the file also keeps branches the session moved away from. */
function activeBranch(text: string): Entry[] {
  const entries = text.split('\n').flatMap(line => {
    try {
      return line ? [JSON.parse(line) as Entry] : [];
    } catch {
      return []; // omp may be writing the last line right now.
    }
  });
  const byId = new Map(entries.filter(entry => 'parentId' in entry).map(entry => [entry.id, entry]));
  const branch: Entry[] = [];
  for (let entry = [...byId.values()].at(-1); entry; entry = byId.get(entry.parentId ?? '')) {
    byId.delete(entry.id);
    branch.push(entry);
  }
  return branch.reverse();
}

/** omp keeps large images outside the session file, in `blobs`; puts them back so they can be shown. */
async function inlineImages(message: Message, blobs: string): Promise<Message> {
  const { content } = message;
  if (!Array.isArray(content) || !content.some(block => block.data?.startsWith('blob:'))) return message;
  const inlined = content.map(async block => {
    const hash = /^blob:sha256:([0-9a-f]{64})$/i.exec(block.data ?? '')?.[1];
    if (!hash) return block;
    const bytes = await readFile(join(blobs, hash)).catch(() => null);
    return bytes ? { ...block, data: bytes.toString('base64') } : block;
  });
  return { ...message, content: await Promise.all(inlined) };
}

async function loadFile(file: string, id: string, blobs: string): Promise<Loaded> {
  const transcript = new Transcript();
  const meta: AgentMeta = {
    id,
    kind: id === 'main' ? 'main' : 'omp',
    role: '',
    task: '',
    model: '',
    status: id === 'main' ? 'idle' : 'completed',
    activity: '',
    tokens: 0,
    cost: 0,
  };
  const branch = activeBranch(await readFile(file, 'utf8'));
  let stopReason: string | undefined;
  let errorMessage: string | undefined;
  let todos: TodoPhase[] = [];
  let webui = false;
  let contextTokens: number | undefined;
  for (const entry of branch) {
    if (entry.type === 'session_init') {
      meta.role = entry.agent ?? '';
      meta.task = entry.task ?? '';
      meta.model = entry.resolvedModel ?? meta.model;
      meta.parentCallId = entry.parentToolCallId;
    } else if (entry.type === 'model_change') {
      meta.model = entry.model ?? meta.model;
    } else if (entry.type === 'compaction') {
      transcript.notice('info', 'Context compacted');
      contextTokens = undefined;
    } else if (entry.type === 'custom' && entry.customType === 'shake-delta-v1') {
      contextTokens = undefined; // omp saves a shake as this, not as a compaction.
    } else if (entry.type === 'custom_message') {
      const { content = '', customType, display, details } = entry;
      transcript.message({ role: 'custom', content, customType, display, details, timestamp: Date.parse(entry.timestamp) });
    } else if (entry.type === 'reset_boundary') {
      transcript.clear(); // `/clear`; what was spent before it still counts.
      contextTokens = undefined;
    } else if (entry.type === 'message' && entry.message) {
      // Live, a tool-call rule is announced by an event; a saved session has only what the model was told.
      if (entry.message.role === 'developer') transcript.rules(entry.message.content);
      else transcript.message(entry.message.role === 'user' ? await inlineImages(entry.message, blobs) : entry.message);
      if (entry.message.role === 'assistant') {
        const { usage } = entry.message;
        webui ||= entry.message.provider === 'open-webui';
        meta.tokens += (usage?.input ?? 0) + (usage?.output ?? 0) + (usage?.cacheWrite ?? 0);
        meta.cost += usage?.cost?.total ?? 0;
        // A failed or stopped request reports zeros, and leaves the context as it was.
        contextTokens = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0) + (usage?.output ?? 0) || contextTokens;
        // What actually answered: a retry fallback or a switch can leave the recorded selector behind.
        const { provider, model } = entry.message;
        if (id !== 'main' && provider && model && splitSelector(meta.model).model !== `${provider}/${model}`) meta.model = `${provider}/${model}`;
        ({ stopReason, errorMessage } = entry.message);
      }
      if (entry.message.toolName === 'todo') todos = entry.message.details?.phases ?? todos;
    }
  }
  transcript.settle();
  if (id !== 'main') Object.assign(meta, splitSelector(meta.model));
  const last = branch.findLast(entry => entry.type === 'message');
  if (last) {
    meta.startedAt = Date.parse(branch[0]!.timestamp);
    meta.endedAt = Date.parse(last.timestamp);
  }
  if (id !== 'main' && stopReason === 'error') {
    meta.status = 'failed';
    if (isRateLimit(errorMessage)) meta.rateLimited = true;
  }
  if (id !== 'main' && stopReason === 'aborted') meta.status = 'aborted';
  return { meta, transcript, todos, webui, contextTokens };
}

/** The orchestrator's saved transcript followed by its workers', nested ones included, in spawn order. */
export async function loadHistory(sessionFile: string): Promise<{ agents: Loaded[]; todos: TodoPhase[]; webui: boolean }> {
  // `<agent dir>/sessions/<project>/<file>.jsonl` next to `<agent dir>/blobs`.
  const blobs = join(dirname(sessionFile), '../../blobs');
  const main = await loadFile(sessionFile, 'main', blobs);
  const folder = sessionFile.replace(/\.jsonl$/, '');
  // A worker's own workers are saved in a folder named after it.
  const names = await readdir(folder, { recursive: true }).catch(() => []);
  const files = names.filter(name => name.endsWith('.jsonl'));
  const workers = await Promise.all(files.map(name => loadFile(join(folder, name), basename(name, '.jsonl'), blobs)));
  // The folder also holds omp's own logs, which have no agent.
  const spawned = workers.filter(({ meta }) => meta.role).sort((a, b) => (a.meta.startedAt ?? 0) - (b.meta.startedAt ?? 0));
  return { agents: [main, ...spawned], todos: main.todos, webui: main.webui || spawned.some(worker => worker.webui) };
}
