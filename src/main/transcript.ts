import { isDeepStrictEqual } from 'node:util';
import type { AgentPatch, Item, ShellStep } from '../shared/types.ts';
import { INTENT_MARKER } from './progress.ts';
import { ISOLATED_TOOL } from './prompt.ts';
import type { AgentEvent, Block, Message, ShellTrace, StreamChange, ToolDetails } from './wire.ts';

/** Longest tool output sent to the window; the full text stays in omp's transcript. */
const MAX_OUTPUT = 20_000;

const shorten = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… ${text.length - MAX_OUTPUT} more characters` : text);

/** A running tool's news is at the end. */
const tail = (text: string) => (text.length > MAX_OUTPUT ? `… ${text.length - MAX_OUTPUT} earlier characters\n${text.slice(-MAX_OUTPUT)}` : text);

/** Text of a message or tool result. */
const textOf = (content: string | Block[] | undefined) =>
  Array.isArray(content)
    ? content
        .map(block => (block.type === 'image' ? '[image]' : (block.text ?? '')))
        .join('\n')
        .trim()
    : (content ?? '');

/** Terminal escape sequences: CSI (colours, cursor) and OSC (titles, links). */
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

/** Drops the lines bash adds for the model from the end of `output`, those whose fact also came as data. */
function withoutNotices(output: string, timed: boolean, exited: boolean) {
  let kept = output;
  while (kept) {
    const end = kept.trimEnd();
    const at = end.lastIndexOf('\n');
    const line = end.slice(at + 1);
    const notice = (timed && /^\[took [^\]]*\]$/.test(line)) || (exited && /^\[(?:exit code -?\d+|ended by [^\]]*)\]$/.test(line)) || ((timed || exited) && line === '(no output)');
    if (!notice) break;
    kept = end.slice(0, Math.max(at, 0)).trimEnd();
  }
  return kept;
}

/** Arguments without omp's intent `i`, which titles the card. */
function withIntent(args: unknown): Partial<ToolItem> {
  if (typeof args !== 'object' || args === null || !('i' in args)) return { args };
  const { i, ...rest } = args;
  return { args: rest, ...(typeof i === 'string' && i !== '' && { intent: labelOf(i) }) };
}

/** An intent may be written `Brief label: detail`. */
function labelOf(intent: string) {
  const colon = intent.indexOf(': ');
  // A label too long to cut at its colon still loses a worker's progress estimate.
  return colon > 0 && colon <= 60 ? intent.slice(0, colon) : intent.replace(INTENT_MARKER, '');
}

/** The UTF-16 index of each character by its UTF-8 byte offset, the end included; holes inside characters. */
function byteIndex(text: string): number[] {
  const index: number[] = [];
  let byte = 0;
  for (let i = 0; i < text.length;) {
    const code = text.codePointAt(i)!;
    index[byte] = i;
    byte += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    i += code < 0x10000 ? 1 : 2;
  }
  index[byte] = text.length;
  return index;
}

/** The simple commands of a traced script; undefined when the trace does not fit `command`. */
function stepsOf({ units = [], script }: ShellTrace, command: string, index: number[]): ShellStep[] | undefined {
  if (script !== undefined && script !== command) return undefined;
  const steps: ShellStep[] = [];
  for (const { at, nodes = [] } of units) {
    for (const { k, lo, hi, state, st, ns, runs } of nodes) {
      // A command skipped after a failure has no position: `lo` and `hi` are 0.
      if (k !== 'simple' || hi <= lo) continue;
      const from = index[at + lo];
      const to = index[at + hi];
      if (from === undefined || to === undefined) return undefined;
      steps.push({ from, to, state, ...(ns !== undefined && { ms: ns / 1e6 }), ...(st && { exit: st }), ...(runs! > 1 && { runs }) });
    }
  }
  return steps.length ? steps : undefined;
}

/** A string (closed or not; a lone trailing backslash is left out), a bracket, a separator or a bare word. */
const JSON_TOKEN = /"[^"\\]*(?:\\[\s\S][^"\\]*)*("?)|[{}[\],:]|[^\s"{}[\],:]+/g;
const JSON_WORD = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;
/** A `\u` escape cut short, not preceded by an escaping backslash. */
const CUT_ESCAPE = /(?<!\\)((?:\\\\)*)\\u[\da-fA-F]{0,3}$/;

/** The arguments in a JSON text that is still being written; `{}` while nothing is usable. */
export function partialArgs(json: string): Record<string, unknown> {
  /** Closers of the open objects and arrays, innermost last. */
  const open: string[] = [];
  /** The longest prefix that only needs closing, and the quote it needs. */
  let usable = '';
  let quote = '';
  let previous = '';
  for (const match of json.matchAll(JSON_TOKEN)) {
    let [token] = match;
    const first = token[0]!;
    if (first === '{' || first === '[') open.push(first === '{' ? '}' : ']');
    else if (first === '}' || first === ']') open.pop();
    const isKey = first === '"' && open.at(-1) === '}' && (previous === '{' || previous === ',');
    previous = first;
    // A key, separator or half a literal is left dangling until its value arrives.
    if (isKey || first === ',' || first === ':' || (!'"{}[]'.includes(first) && !JSON_WORD.test(token))) continue;
    const unclosed = first === '"' && match[1] === '';
    if (unclosed) token = token.replace(CUT_ESCAPE, '$1');
    quote = unclosed ? '"' : '';
    usable = json.slice(0, match.index + token.length);
  }
  try {
    return JSON.parse(usable + quote + open.reverse().join(''));
  } catch {
    return {}; // Nothing yet, or the model wrote something that is not JSON.
  }
}

/** An image whose bytes are at hand; one whose file is missing stays `blob:…`. */
const isPicture = (block: Block) => block.type === 'image' && block.data !== undefined && !block.data.startsWith('blob:');

/** How omp words a message from another agent; the body may hold blank lines, the reply hint is one paragraph. */
const IRC = /^<irc>\nIncoming IRC message from agent `([^`\n]+)`:\n\n([\s\S]*?)\n\n(?:Sent while (?:(?!\n\n)[\s\S])*\n\n)?If response expected, reply via (?:(?!\n\n)[\s\S])*\n<\/irc>$/;

/**
 * A rule as omp words it for the model, in a developer or `ttsr-injection` message; one message may hold several.
 * An interrupting one ends its preamble with `MUST comply:`, the others with their first paragraph.
 */
const RULE = /<system-(interrupt|reminder) reason="rule_violation" rule="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/system-\1>/g;

type ToolItem = Extract<Item, { kind: 'tool' }>;

/** What a tool result says about itself beyond its text; absent facts add no key. */
function factsOf(details: ToolDetails | undefined): Partial<ToolItem> {
  const facts: Partial<ToolItem> = {};
  if (!details) return facts;
  const { diff, wallTimeMs, exitCode, matchCount, fileCount, timeoutSeconds, phases } = details;
  if (typeof timeoutSeconds === 'number') facts.timeoutMs = timeoutSeconds * 1000;
  if (Array.isArray(phases)) facts.todos = phases;
  if (typeof diff === 'string') facts.diff = shorten(diff);
  if (typeof wallTimeMs === 'number') facts.ms = wallTimeMs;
  if (typeof exitCode === 'number') facts.exitCode = exitCode;
  if (typeof matchCount === 'number' && typeof fileCount === 'number') facts.found = { matches: matchCount, files: fileCount };
  return facts;
}

/** A finished call's item fields, from the live event or the saved message. */
function resultOf(name: string, content: string | Block[] | undefined, details: ToolDetails | undefined, failed?: boolean, idle?: boolean) {
  const facts = factsOf(details);
  const display = details?.displayContent;
  let text: string | undefined;
  if (name === 'read' && typeof display === 'object' && typeof display.text === 'string') {
    text = display.text;
    if (typeof display.startLine === 'number') facts.firstLine = display.startLine;
  } else if ((name === 'grep' || name === 'glob') && typeof display === 'string') text = display;
  const output = withoutNotices((text ?? textOf(content)).replace(ANSI, ''), facts.ms !== undefined, facts.exitCode !== undefined);
  const status: ToolItem['status'] = failed ? 'error' : 'done';
  // A command's card shows its last lines; other results are read from the top.
  return { status, output: (name === 'bash' || name === 'eval' ? tail : shorten)(output), ...facts, ...(idle && { idle }) };
}

/** Turns omp session events (live) and messages (from disk) into display items, tracking what changed. */
export class Transcript {
  items: Item[] = [];
  #dirty = new Set<number>();
  #tools = new Map<string, number>();
  /** Tool items whose arguments are still streaming, with the JSON so far. Parsed once per patch, not per delta. */
  #partial = new Map<number, { json: string; stale: boolean }>();
  /** `byteIndex` of each running bash command, by call id: its trace comes many times. */
  #byteIndexes = new Map<string, { command: string; index: number[] }>();
  /** The assistant message being streamed: its content blocks and the item each one shows as. */
  #live: { blocks: Block[]; at: number[] } | null = null;
  /** What the running turn has used since the user message that started it. */
  #turn: { start: number; tokens: number; cost: number } | null = null;
  #turnEnd = 0;

  get changed() {
    return this.#dirty.size > 0;
  }

  #parsePartial() {
    for (const [index, partial] of this.#partial) {
      if (!partial.stale) continue;
      partial.stale = false;
      this.#set(index, { ...(this.items[index] as ToolItem), ...withIntent(partialArgs(partial.json)) });
    }
  }

  takePatch(): AgentPatch {
    this.#parsePartial();
    const items = [...this.#dirty].filter(i => i < this.items.length).map((i): [number, Item] => [i, this.items[i]!]);
    this.#dirty.clear();
    return { length: this.items.length, items };
  }

  clear() {
    this.items = [];
    this.#tools.clear();
    this.#partial.clear();
    this.#byteIndexes.clear();
    this.#live = null;
    this.#turn = null;
    this.#turnEnd = 0;
    this.#dirty.clear();
    this.#dirty.add(0); // Makes the next patch report the new length.
  }

  /** Replaces everything, marking only the items that differ. */
  replace(items: Item[]) {
    for (let i = 0; i < Math.max(items.length, this.items.length); i++) {
      if (!isDeepStrictEqual(items[i], this.items[i])) this.#dirty.add(i);
    }
    this.items = items;
  }

  notice(level: 'info' | 'warning' | 'error', text: string, markdown?: true) {
    const last = this.items.at(-1);
    if (last?.kind === 'notice' && !last.sender && last.text === text) return;
    this.#append({ kind: 'notice', level, text, ...(markdown && { markdown }) });
  }

  #append(item: Item) {
    this.#dirty.add(this.items.length);
    return this.items.push(item) - 1;
  }

  #set(index: number, item: Item) {
    this.items[index] = item;
    this.#dirty.add(index);
  }

  #tool(callId: string, name: string, change: Partial<ToolItem>) {
    // Only accepted tasks belong in the private worker pane, never in the planner's tool card.
    if ('args' in change) change = name === ISOLATED_TOOL.name ? { args: {} } : { ...change, ...withIntent(change.args) };
    const index = this.#tools.get(callId);
    if (index === undefined) {
      this.#tools.set(callId, this.#append({ kind: 'tool', callId, name, args: {}, status: 'running', output: '', ...change }));
    } else {
      if ('args' in change) this.#partial.delete(index); // Whole arguments replace the streamed ones.
      this.#set(index, { ...(this.items[index] as ToolItem), ...change });
    }
  }

  /** `steps` for a call's item, when the trace fits its command. */
  #traced(callId: string, trace: ShellTrace | undefined): { steps?: ShellStep[] } {
    const item = trace && this.items[this.#tools.get(callId) ?? -1];
    if (!item || item.kind !== 'tool') return {};
    const command = (item.args as { command?: unknown } | undefined)?.command;
    if (typeof command !== 'string') return {};
    let known = this.#byteIndexes.get(callId);
    if (known?.command !== command) this.#byteIndexes.set(callId, (known = { command, index: byteIndex(command) }));
    const steps = stepsOf(trace, command, known.index);
    return steps ? { steps } : {};
  }

  #finish(callId: string, name: string, content: string | Block[] | undefined, details: ToolDetails | undefined, failed?: boolean, idle?: boolean) {
    this.#tool(callId, name, { ...resultOf(name, content, details, failed, idle), ...this.#traced(callId, details?.trace) });
    this.#byteIndexes.delete(callId);
  }

  /** The rules in a message omp wrote to the model; live, only the ones with no `ttsr_triggered` event come here. */
  rules(content: string | Block[] | undefined) {
    for (const [, , name, body] of textOf(content).matchAll(RULE)) {
      const complied = body!.indexOf('MUST comply:\n\n');
      const text = complied >= 0 ? body!.slice(complied + 'MUST comply:\n\n'.length) : body!.slice(body!.indexOf('\n\n') + 1);
      this.#append({ kind: 'rule', name: name!, text: shorten(text.trim()) });
    }
  }

  /** The initial snapshot includes the settled history, so only later changes need patches. */
  finishReplay() {
    this.settle();
    this.#dirty.clear();
  }

  /** Ends whatever an interrupted run left open. */
  settle() {
    this.#parsePartial(); // An interrupted call keeps what was seen of its arguments.
    this.#partial.clear();
    this.#live = null;
    for (const [index, item] of this.items.entries()) {
      if (item.kind === 'tool' && item.status === 'running') this.#set(index, { ...item, status: 'error', output: item.output || 'Interrupted' });
      else if ((item.kind === 'text' || item.kind === 'thinking') && item.live) this.#set(index, { ...item, live: false });
    }
  }

  apply(event: AgentEvent) {
    switch (event.type) {
      case 'message_start':
        if (event.message.role === 'assistant') this.#live = { blocks: [], at: [] };
        break;
      case 'message_update':
        this.#update(event.assistantMessageEvent, event.message?.content);
        break;
      case 'message_end':
        this.message(event.message);
        break;
      case 'tool_execution_start':
        this.#tool(event.toolCallId, event.toolName, { args: event.args, ...(event.intent && { intent: labelOf(event.intent) }) });
        break;
      case 'tool_execution_update': {
        const details = event.partialResult?.details;
        this.#tool(event.toolCallId, event.toolName, {
          output: tail(textOf(event.partialResult?.content).replace(ANSI, '')),
          ...(details?.timeoutSeconds !== undefined && { timeoutMs: details.timeoutSeconds * 1000 }),
          ...this.#traced(event.toolCallId, details?.trace),
        });
        break;
      }
      case 'tool_execution_end': {
        const { content, details, noop, useless } = event.result ?? {};
        this.#finish(event.toolCallId, event.toolName, content, details, event.isError, noop || useless);
        break;
      }
      case 'notice':
        this.notice(event.level === 'error' || event.level === 'warning' ? event.level : 'info', event.message);
        break;
      case 'ttsr_triggered':
        for (const { name, content } of event.rules) this.#append({ kind: 'rule', name, text: shorten(content.trim()) });
        break;
      case 'auto_retry_start':
        this.notice('warning', `Retrying${event.errorMessage ? `: ${event.errorMessage}` : ''}`);
        break;
      case 'retry_fallback_applied':
        this.notice('warning', `Switched from ${event.from} to ${event.to}${event.reason ? `: ${event.reason}` : ''}`);
        break;
      case 'auto_compaction_end':
      case 'manual_compaction_end':
        if (event.type === 'auto_compaction_end' && event.action === 'shake') {
          if (!event.aborted && !event.skipped) this.notice('info', 'Context shaken: old tool output trimmed');
        } else if (event.result) this.notice('info', 'Context compacted');
        break;
    }
  }

  /** The orchestrator streams deltas; workers send the whole message so far (`snapshot`) with each event. */
  #update(change: StreamChange, snapshot: Message['content'] | undefined) {
    this.#live ??= { blocks: [], at: [] };
    const whole = Array.isArray(snapshot) ? snapshot : change.type === 'start' ? change.message?.content : undefined;
    if (Array.isArray(whole)) {
      this.#live.blocks = whole;
      this.#showAll(true);
      return;
    }
    const index = change.contentIndex;
    if (index === undefined) return;
    const { blocks } = this.#live;
    const block = blocks[index];
    const { delta = '' } = change;
    if (change.type === 'toolcall_delta') {
      if (block?.name === ISOLATED_TOOL.name) return;
      const item = block?.type === 'toolCall' ? this.#tools.get(block.id!) : undefined;
      if (item === undefined) return;
      const partial = this.#partial.get(item);
      if (partial) {
        partial.json += delta;
        partial.stale = true;
      } else this.#partial.set(item, { json: delta, stale: true });
      this.#dirty.add(item);
      return;
    }
    if (change.type === 'text_delta') blocks[index] = { type: 'text', text: (block?.text ?? '') + delta };
    else if (change.type === 'thinking_delta') blocks[index] = { type: 'thinking', thinking: (block?.thinking ?? '') + delta };
    else if (change.type === 'text_end') blocks[index] = { type: 'text', text: change.content };
    else if (change.type === 'thinking_end') blocks[index] = { ...change.block, type: 'thinking', thinking: change.content };
    else if (change.toolCall ?? change.block) blocks[index] = (change.toolCall ?? change.block)!;
    else return;
    this.#show(index, !change.type.endsWith('_end'));
  }

  #showAll(live: boolean) {
    const { blocks, at } = this.#live!;
    // Only the last block can still be growing.
    for (let i = 0; i < Math.max(blocks.length, at.length); i++) this.#show(i, live && i === blocks.length - 1);
  }

  #show(index: number, live: boolean) {
    const { blocks, at } = this.#live!;
    const block = blocks[index];
    if (block?.type === 'toolCall') {
      this.#tool(block.id!, block.name!, { args: block.arguments });
      return;
    }
    const item: Item =
      block?.type === 'thinking' && !block.narration ? { kind: 'thinking', text: block.thinking ?? '', live, ms: block.duration } : { kind: 'text', text: block?.thinking ?? block?.text ?? '', live };
    const known = at[index];
    if (known === undefined) at[index] = this.#append(item);
    else if (!isDeepStrictEqual(this.items[known], item)) this.#set(known, item);
  }

  /** Adds an assistant message to the turn; the one that stops puts the total on its last text, shown at `at`. */
  #count({ usage, stopReason, timestamp, duration = 0 }: Message, at: number[]) {
    const turn = this.#turn;
    if (!turn) return;
    turn.tokens += (usage?.input ?? 0) + (usage?.output ?? 0) + (usage?.cacheWrite ?? 0);
    turn.cost += usage?.cost?.total ?? 0;
    if (stopReason !== 'stop' && stopReason !== 'aborted') return;
    this.#turn = null;
    if (timestamp === undefined) return;
    this.#turnEnd = timestamp + duration;
    if (stopReason === 'aborted') return;
    const last = at.findLast(index => {
      const item = this.items[index];
      return item?.kind === 'text' && item.text !== '';
    });
    if (last === undefined) return;
    const item = this.items[last] as Extract<Item, { kind: 'text' }>;
    this.#set(last, { ...item, usage: { ms: this.#turnEnd - turn.start, tokens: turn.tokens, cost: turn.cost } });
  }

  /** A finished message, authoritative over what was streamed. */
  message(message: Message) {
    switch (message.role) {
      case 'user': {
        if (message.synthetic) break;
        // A steer in the middle of a turn does not restart it. A queued message is stamped when it was
        // queued, so its turn starts no earlier than the one before ended.
        if (message.timestamp !== undefined) this.#turn ??= { start: Math.max(message.timestamp, this.#turnEnd), tokens: 0, cost: 0 };
        let { content } = message;
        let images: string[] = [];
        if (Array.isArray(content)) {
          images = content.filter(isPicture).map(block => `data:${block.mimeType};base64,${block.data}`);
          if (images.length) content = content.filter(block => !isPicture(block));
        }
        const text = shorten(textOf(content));
        const from = message.attribution === 'agent' ? 'orchestrator' : 'you';
        if (text || images.length) this.#append({ kind: 'user', text, from, ...(images.length > 0 && { images }) });
        break;
      }
      case 'assistant':
        this.#live ??= { blocks: [], at: [] };
        this.#live.blocks = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
        this.#showAll(false);
        this.#count(message, this.#live.at);
        this.#live = null;
        if (message.stopReason === 'error') this.notice('error', message.errorMessage ?? 'The model request failed');
        break;
      case 'toolResult':
        this.#finish(message.toolCallId!, message.toolName!, message.content, message.details, message.isError, message.noop || message.useless);
        break;
      case 'custom': {
        // A rule that matched prose without interrupting it has no event of its own.
        if (message.customType === 'ttsr-injection') {
          this.rules(message.content);
          break;
        }
        if (!message.display) break;
        if (message.customType === 'skill-prompt' && message.details?.name) {
          const { name, prompt } = message.details;
          if (message.timestamp !== undefined) this.#turn ??= { start: Math.max(message.timestamp, this.#turnEnd), tokens: 0, cost: 0 };
          this.#append({ kind: 'skill', name, ...(prompt && { prompt: shorten(prompt) }) });
          break;
        }
        const content = textOf(message.content);
        const irc = IRC.exec(content);
        if (irc) {
          this.#append({ kind: 'notice', level: 'info', sender: irc[1]!, text: irc[2]! });
          break;
        }
        const text = shorten(content);
        // The results themselves are in each worker's own transcript.
        const workers = [...text.matchAll(/<task-result id="([^"]+)"/g)].map(match => match[1]);
        this.notice('info', workers.length ? `Results in from ${workers.join(', ')}` : text);
        break;
      }
    }
  }
}
