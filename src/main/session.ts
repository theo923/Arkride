import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { ISOLATED_PROVIDER, hasIsolated, isolatedId, isolatedModel } from '../shared/isolated.ts';
import type { BrowserAction, BrowserToolArgs, BrowserToolContent } from '../shared/browser.ts';
import { isolatedCommand } from '../shared/commands.ts';
import type {
  AgentMeta,
  AgentPatch,
  Assignment,
  CommandInfo,
  GitInfo,
  ImageAttachment,
  ModelChoice,
  ModelInfo,
  OpenItem,
  ProgressReport,
  ProjectFinalized,
  Quota,
  QueuedMessage,
  SessionRouting,
  SessionSnapshot,
  SessionState,
  Settings,
  Status,
  UiAnswer,
  UiRequest,
} from '../shared/types.ts';
import { MAX_WORKERS, ORCHESTRATOR_SHAKE_AT, WORKER_SHAKE_AT, workerCap } from '../shared/limits.ts';
import { replyImagePaths, replyKey } from '../shared/markdownImages.ts';
import type { PetSignal } from './petEvents.ts';
import { parseSuggestions, parseSummary, parseTitle } from '../shared/suggestions.ts';
import { effectiveRouting, snapshotRouting } from '../shared/sessionRouting.ts';
import { firstReset, workerChoices } from '../shared/workerChoices.ts';
import { workerCheckArgs } from './workerCheck.ts';
import { accessArgs, agentPools, allowedAccounts, type ListedAccount, listAccounts, retryOverlay, userChains } from './accountAccess.ts';
import { type AccountPolicy, accountPolicies } from './accountPriority.ts';
import { IsolatedFailure, type IsolatedChild, type IsolatedDelegation, MAX_ISOLATED_ANSWER, runIsolated } from './isolated.ts';
import { containsSecret } from './isolatedPolicy.ts';
import { loadHistory, splitSelector } from './history.ts';
import { readSessionImage } from './image.ts';
import { dropWebuiModels } from './migrate.ts';
import { SANDBOX_SETTINGS, SANDBOX_TOOL, SANDBOX_TOOLS, sandboxCommand } from './networkSandbox.ts';
import { OmpClient, toCommands } from './omp.ts';
import { finishWork, trackWork } from './openItems.ts';
import { appendLog } from './persist.ts';
import { intentPercent, splitProgress, todoPercent, todosOf } from './progress.ts';
import { ASSISTANT_TOOL, ISOLATED_TOOL, BROWSER_TOOL, MERGE_TOOL, type MergeToolArgs, orchestratorPrompt, PROGRESS_QUESTION, relayPrompt } from './prompt.ts';
import { repoStats } from './repoStats.ts';
import { Transcript } from './transcript.ts';
import { workerPoolArgs } from './workerPool.ts';
import { CONTINUE_PROMPT, isRateLimit, type ModelRequest, rateLimitSignal, recoveryArgs, switchReply } from './workerRecovery.ts';
import type { ChatRef, OpenWebUI } from './webui.ts';
import type { AgentEvent, Frame, HostToolCall, Message, OmpState, OmpStats, UiFrame, WorkerProgress } from './wire.ts';
import type { Workspace } from './workspace.ts';

const RECOVERABLE_HANDOFF_ERROR = /handoff input does not fit|handoff generation produced an invalid document\b/i;

/** An Open WebUI worker. Its transcript stays on the server; Arkride keeps only where to find it. */
interface AssistantRecord {
  id: string;
  task: string;
  chat?: ChatRef;
  parentCallId?: string;
  startedAt: number;
  endedAt?: number;
  /** Its answers never reached the orchestrator. Records from before lack this: their session cannot be continued. */
  private?: true;
}

export interface SessionRecord extends Assignment {
  desktopOnly?: boolean;
  id: string;
  projectId: string;
  title: string;
  updatedAt: number;
  /** null means no completed reply; older records without this field may have a completed progress report. */
  completedAt?: number | null;
  sessionFile?: string;
  /** The copy an isolated session works in. */
  workspace?: Workspace;
  /** Its changes were merged into the project, and no work has started in it since. */
  finalized?: true;
  /** The merge session that finalized it; goes with `finalized`. */
  mergedInto?: string;
  assistants: AssistantRecord[];
  removed?: string[];
  /** Whether the advisor is on; undefined leaves it to omp's settings. */
  advisor?: boolean;
  /** A fork's source transcript, until omp has saved the fork's own. */
  forkFrom?: string;
  /** Forked from a session no omp may resume. */
  tainted?: true;
  /** Progress reports since the last `/clear`, oldest first. Replaced on change, never mutated: a fork shares it. */
  reports?: ProgressReport[];
  /** The next-step ideas of the orchestrator's last reply. Replaced on change, never mutated: a fork shares it. */
  suggestions?: string[];
  /** What the last run that said so got done. */
  summary?: string;
  openItems?: OpenItem[];
  /** Live tasks only; if still here on restart, the run was interrupted. */
  pendingWork?: string[];
  /**
   * Set on a merge session until it is finalized: the sessions it was given, and by the id of each it has taken in the
   * tree of that copy which it merged.
   */
  merge?: { sources: string[]; taken: Record<string, string>; reviewed?: string[] };
}

export interface SessionHost {
  folder: string;
  omp: string;
  settings: Settings;
  webui: OpenWebUI | null;
  isolatedIds?(cwd: string): string[];
  runIsolated?: typeof runIsolated;
  /** The accounts' usage, read anew. */
  quota(): Promise<Quota>;
  push(id: string, state: SessionState, agents: Record<string, AgentPatch>): void;
  pet?(session: Session, agent: string, signal: PetSignal): void;
  /** Acts on the tabs of the user's browser. */
  browserTool?(args: BrowserToolArgs, signal: AbortSignal): Promise<BrowserToolContent[]>;
  /** The record or status changed: save it and refresh the session list. */
  changed(): void;
  /** The session's omp listed its slash commands. */
  commands(session: Session, commands: CommandInfo[]): void;
  /** A `/mcp` command changed which MCP servers there are. */
  mcpChanged(): void;
  /** Answers the merge session's `merge_sessions` call. */
  mergeTool(session: Session, args: MergeToolArgs): Promise<string>;
  /** Makes the isolated session's copy, stores it on the record and saves. */
  isolate(session: Session): Promise<void>;
  /** The files the session works on may have changed. */
  filesChanged(session: Session): void;
  /** Something the user may want to come back for. */
  attention(session: Session, text: string, kind?: 'completion'): void;
}

interface HostRun {
  controller: AbortController;
  hostCallId?: string;
  parent?: AbortSignal;
  done?: Promise<unknown>;
}

interface Agent {
  meta: AgentMeta;
  transcript: Transcript;
  metaChanged: boolean;
  /** Messages waiting for this worker to finish: `steer_subagent` cannot queue. */
  held: { text: string; images: ImageAttachment[] }[];
  /** A worker's `contextTokens` as last reported. */
  contextTokens?: number;
  /**
   * Set once a worker's context was compacted: the figure stays off until the worker has had a model reply since and
   * reports other than `tokens`, what it reported before.
   */
  compacted?: { tokens: number | undefined; answered: boolean };
}

/** One worker's model switch, from the request until omp confirms or refuses it. */
interface ModelSwitch {
  model: string;
  selector: string;
  /** Sent `/switch` to the running worker. Otherwise it is stopped: the extension sets the model, and it is woken. */
  steered: boolean;
  /** For a woken worker: what names the extension's answer, and what has been seen of it. */
  token: string;
  applied: boolean;
  started: boolean;
  timers: NodeJS.Timeout[];
  /** Settles the switch; an error means it did not happen. */
  end(error?: Error): void;
}

/** A progress report asked of omp and not finished there. */
interface PendingReport {
  /** omp's record, known from its `running` frame. */
  id?: string;
  startedAt: number;
  /** Nobody wants its answer any more. */
  cancelled: boolean;
  /** Settles once omp is done with it: one side question runs at a time. */
  done: PromiseWithResolvers<void>;
}

/** The orchestrator ran out of usage: being looked into, then, with `at` and `model`, waited out. */
interface Outage {
  at?: number;
  model?: string;
  timer?: NodeJS.Timeout;
}

const FLUSH_MS = 40;
/** A retry further off than this is a usage limit, not a backoff: omp's own `retry.maxDelayMs`. */
const LONG_RETRY_MS = 5 * 60_000;
/** Past a reset, so that the provider counts it and omp has ended the run it was stopped in. */
const RESET_MARGIN_MS = 15_000;
/** A long wait is timed in steps: a timer may not count the time the computer sleeps. */
const RESET_CHECK_MS = 30_000;
/** How long a switch waits for omp: waking a worker goes through the orchestrator, which may be busy. */
const SWITCH_TIMEOUT_MS = 5 * 60_000;
/** A woken worker can start after the orchestrator's turn has already ended. */
const WAKE_GRACE_MS = 60_000;
/** An idle worker takes a model in milliseconds; a parked one only once the orchestrator revives it. */
const IDLE_APPLY_MS = 2000;
const APPLY_POLL_MS = 100;
const POLL_MS = 1500;
/** An omp process with nothing to do is stopped after this; the next prompt resumes it from its transcript. */
const IDLE_STOP_MS = 15 * 60_000;
/** How many idle workers the orchestrator is told about. */
const MAX_LISTED = 5;
/** Only the orchestrator starts workers: nested ones would slip past its budget. */
const MAX_DEPTH = 1;
/** Disable native web clients before tools load. Keep individual MCP tool names visible to the policy hook. */
const WEB_POLICY = {
  browser: { enabled: false },
  computer: { enabled: false },
  fetch: { enabled: false },
  web_search: { enabled: false },
  images: { urls: { enabled: false } },
  mcp: { evalNamespaces: false, namespaceThreshold: 0 },
};
/** What everything waiting for a called-off launch is rejected with. */
const CANCELLED = new Error('Stopped before omp started');
const REVIEW_PREFIX = 'arkride-isolated-review:';
class IsolatedDispatchFailure extends Error {}

/** One start of omp, from the first thing read for it until its process is gone. */
interface Launch {
  controller: AbortController;
  client: Promise<OmpClient>;
  omp?: OmpClient;
  /** Only state reported by this process, never restored transcript metadata. */
  model?: string;
  thinking?: string;
  /** Past calling off: omp runs, and takes an `abort` itself. */
  ready: boolean;
}

/** The sessions with work that had none, or did not exist, when `before` was taken. */
export function startedWork<T extends { readonly hasWork: boolean }>(sessions: Iterable<T>, before: ReadonlySet<T>) {
  return [...sessions].filter(entry => entry.hasWork && !before.has(entry));
}

/**
 * Finalizes `entries` one after another, oldest first, so that each merges against what the earlier ones brought in.
 * `blocked` is asked right before a session's turn and says why it cannot be done now. One that fails does not stop the
 * rest; `stopped` does.
 */
export async function finalizeInTurn(
  entries: { id: string; title: string; updatedAt: number }[],
  { blocked, finalize, stopped }: { blocked(id: string): string | undefined; finalize(id: string): Promise<void>; stopped(): boolean },
): Promise<ProjectFinalized> {
  const done: ProjectFinalized = { finalized: 0, failed: [] };
  // Sorted now: working on one changes its time.
  for (const { id, title } of [...entries].sort((a, b) => a.updatedAt - b.updatedAt)) {
    let reason = stopped() ? 'the project was removed' : blocked(id);
    if (!reason) {
      try {
        await finalize(id);
        done.finalized++;
        continue;
      } catch (error) {
        reason = (error as Error).message;
      }
    }
    done.failed.push({ title, reason });
  }
  return done;
}

/** What became of a merge session's sources, by title. */
export interface MergedSources {
  merged: string[];
  kept: ProjectFinalized['failed'];
}

/** What finalizing did, as markdown. `sources`: of a merge session, which ran on `model`. */
export function finalizedNote(sources?: MergedSources, model = '') {
  // Titles and errors are shown as they are: every ASCII punctuation mark escaped, on one line.
  const literal = (text: string) => text.replace(/\s+/g, ' ').replace(/[!-/:-@[-`{-~]/g, '\\$&');
  const parts = ['**Finalized** — the changes are in the project folder.'];
  if (sources?.merged.length) parts.push(`Merged${model && ` by ${literal(model)}`}:`, sources.merged.map(title => `- ${literal(title)}`).join('\n'));
  if (sources?.kept.length) parts.push('Kept their copy:', sources.kept.map(({ title, reason }) => `- ${literal(title)} — ${literal(reason)}`).join('\n'));
  return parts.join('\n\n');
}

/** The session merging `id`'s work, which must not be finalized until that one is finalized or removed. */
export function reservedBy<T extends Pick<SessionRecord, 'id' | 'merge' | 'workspace'>>(records: T[], id: string): T | undefined {
  return records.find(entry => entry.id !== id && entry.workspace && entry.merge?.sources.includes(id));
}

/**
 * Cleans up after a merge session's result reached the project: the sources it confirmed are finalized with the tree
 * it took of each, the others keep their copies. One that fails keeps its copy too, and the rest go on.
 */
export async function finalizeMerged(
  { sources, taken }: NonNullable<SessionRecord['merge']>,
  confirmed: string[],
  { titleOf, finalize }: { titleOf(id: string): string | undefined; finalize(id: string, revision: string): Promise<void> },
): Promise<MergedSources> {
  const merged: string[] = [];
  const kept: ProjectFinalized['failed'] = [];
  for (const id of sources) {
    // Undefined: the session or its copy is gone already.
    const title = titleOf(id);
    if (title === undefined) continue;
    const revision = taken[id];
    if (!revision || !confirmed.includes(id)) {
      kept.push({ title, reason: 'its work was not confirmed as merged' });
      continue;
    }
    try {
      await finalize(id, revision);
      merged.push(title);
    } catch (error) {
      kept.push({ title, reason: (error as Error).message });
    }
  }
  return { merged, kept };
}

/** Only the last completed assistant answer can return to an isolated parent. */
function isolatedAnswer(message?: Message) {
  if (!message || message.role !== 'assistant' || (message.stopReason && message.stopReason !== 'stop')) return '';
  if (typeof message.content === 'string') return message.content.slice(0, MAX_ISOLATED_ANSWER);
  let text = '';
  for (const block of message.content) {
    if (block.type === 'text' && typeof block.text === 'string') text += block.text.slice(0, MAX_ISOLATED_ANSWER - text.length);
    if (text.length === MAX_ISOLATED_ANSWER) break;
  }
  return text;
}

const selector = ({ model, thinking }: ModelChoice) => (model && thinking ? `${model}:${thinking}` : model);
const isIsolated = ({ model }: ModelChoice) => ISOLATED_PROVIDER.test(model);
const nativeChoice = ({ model }: ModelChoice) => !ISOLATED_PROVIDER.test(model);
const ISOLATED_SWITCH = /^\s*\/(?:switch|model|advisor)\b[^\n]*\bisolated(?:[/:]|\s|$)/i;
function nativeAccounts<T>(accounts: Record<string, T>) {
  let filtered: Record<string, T> | undefined;
  for (const provider in accounts) {
    if (!ISOLATED_PROVIDER.test(provider)) continue;
    filtered ??= { ...accounts };
    delete filtered[provider];
  }
  return filtered ?? accounts;
}
/** The workers' models when the orchestrator has to choose among them, which omp is set up for when it starts. */
const poolOf = ({ workers, workersOff }: { workers: ModelChoice[]; workersOff?: boolean }) => (!workersOff && workers.length > 1 ? workers.map(selector) : []);
const isActive = (status: Status) => status === 'running' || status === 'waiting';
/** `/mcp` and its subcommand. */
const MCP_COMMAND = /^\/mcp(?=$|[\s:])(?:[\s:]+(\S+))?/;
/** `/advisor` in a form that turns it on or off. */
const ADVISOR_TOGGLE = /^\/advisor(?:[\s:]+(?:on|off))?\s*$/;
/** `/btw`: asked beside the run. */
const SIDE_QUESTION = /^\/btw(?:\s+|$)/;

/** What the agent is doing after `event`, or undefined when the event does not say. */
function activityOf(event: AgentEvent): string | undefined {
  if (event.type === 'tool_execution_start') return event.toolName;
  if (event.type === 'tool_execution_end') return 'Thinking';
  if (event.type !== 'message_update') return undefined;
  const { type, block, contentIndex = 0 } = event.assistantMessageEvent;
  if (type === 'thinking_start') return 'Thinking';
  if (type === 'text_start') return 'Writing';
  if (type !== 'toolcall_start') return undefined;
  const content = event.message?.content;
  return (block ?? (Array.isArray(content) ? content[contentIndex] : undefined))?.name;
}

/** Reads `git status --porcelain=v2 --branch`. */
export function parseGitStatus(output: string): GitInfo {
  const git = { branch: '', staged: 0, dirty: 0, untracked: 0 };
  for (const line of output.split('\n')) {
    if (line.startsWith('# branch.head ')) git.branch = line.slice('# branch.head '.length).trim();
    else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      // `1 XY …`: X is the index, Y the working tree.
      if (line[2] !== '.') git.staged++;
      if (line[3] !== '.') git.dirty++;
    } else if (line.startsWith('u ')) git.dirty++;
    else if (line.startsWith('? ')) git.untracked++;
  }
  return git;
}

export class Session {
  readonly record: SessionRecord;
  #host: SessionHost;
  readonly #sandbox = process.env.ARKRIDE_NETWORK_SANDBOX === '1';
  #projectPath: string;
  /** Who waits for the run to end. */
  #run: PromiseWithResolvers<void> | undefined;
  #interruptions = 0;
  /** What a merge session's `finish` listed, held until that run ends. */
  #finish: { merged: string[] } | undefined;
  #agents = new Map<string, Agent>();
  #state: SessionState = { todos: [], requests: [], queued: [], removed: [], git: null };
  #finishedReply = false;
  #overflow: { handoffRejected: boolean } | 'handoff' | 'resuming' | 'attempted' | undefined;
  #gitRunning = false;
  #gitAgain = false;
  #loaded: Promise<void> | null = null;
  /** The saved transcript holds text Open WebUI wrote, so no omp may resume it. */
  #tainted = false;
  #omp: OmpClient | null = null;
  #launch: Launch | null = null;
  /** A steer arriving during an idle prompt's model check must not overtake that prompt. */
  #preparing: { client: Promise<OmpClient>; controller: AbortController } | null = null;
  #changingModel: Promise<void> | null = null;
  /** Launches called off and not yet over: the next one and `stop` wait for them. */
  #cancelled: Promise<unknown> = Promise.resolve();
  #deleted = false;
  #flushTimer: NodeJS.Timeout | null = null;
  #idleTimer: NodeJS.Timeout | undefined;
  #reportTimer: NodeJS.Timeout | undefined;
  #report: PendingReport | null = null;
  #reportsChanged = false;
  /** Set by Stop and `/clear`: no more reports until a prompt is sent or a run begins. */
  #reportsHalted = false;
  /** The user's own side questions: how many are being sent, and the records of those running. */
  #asking = 0;
  #asides = new Set<string>();
  /** Host calls and independent workers. Wait for dedicated processes to exit on shutdown. */
  #runs = new Map<string, HostRun>();
  /** These confirmations are local, never extension UI responses. */
  #reviews = new Map<string, (approved: boolean) => void>();
  #isolatedStarts = 0;
  #isolatedFailed = new Set<string>();
  #isolatedActive = new Set<string>();
  #isolatedNotices = new Set<string>();
  #stopping = false;
  /** The omp process ending for a restart or for idleness; a new one starts after it. */
  #closing: Promise<void> | null = null;
  /** The worker models this omp started with, see `poolOf`. */
  #pool: string[] = [];
  /** This omp started with workers off. */
  #workersOff = false;
  /** The MCP servers, worker models or advisor changed since this omp started. */
  #outdated = false;
  /** omp last reported the advisor on. */
  #advisorOn = false;
  /** Who shows the output of the `/mcp` command being run. */
  #outputTo: Agent | null = null;
  /** The orchestrator's running `wait` call, until it has been given a queued message. */
  #waitCall: string | null = null;
  /** Model switches under way, by worker. */
  #switches = new Map<string, ModelSwitch>();
  /** Models asked of stopped workers, and the file the extension reads them from. */
  #requests = new Map<string, ModelRequest>();
  #requestFile = '';
  /** The idle workers, for the pool extension to tell the orchestrator about; empty with workers off. */
  #rosterFile = '';
  /** The preferred accounts, as this omp process was started with them. */
  #accountPolicies: AccountPolicy[] | undefined;
  /** The accounts this omp process may use, the signed-in providers and the user's own fallback chains, as it started. */
  #allowed: Record<string, string[]> = {};
  #providers: string[] = [];
  #ownChains: Record<string, unknown> = {};
  /** Replaced or cleared, what was under way for it is dropped. */
  #outage: Outage | null = null;
  /** By model, until when omp said its provider refuses it. */
  #refused = new Map<string, number>();
  /** The model of the orchestrator's last refused request. */
  #refusedModel = '';

  constructor(record: SessionRecord, projectPath: string, host: SessionHost) {
    record.routing ??= snapshotRouting(host.settings);
    this.record = record;
    this.#projectPath = projectPath;
    this.#host = host;
    this.#state.removed = record.removed ?? [];
    this.#agent('main', 'main');
  }

  get #isolatedPlanner() {
    return isIsolated(this.record.planner);
  }

  get #isolatedWorker() {
    const { workers, workersOff, isolated, workspace, merge } = this.record;
    return !this.#isolatedPlanner && !this.#sandbox && !workersOff && !isolated && !workspace && !merge && workers.some(isIsolated);
  }

  get #isolatedOnly() {
    return this.record.workers.some(isIsolated) && !this.record.workers.some(nativeChoice);
  }

  /** The isolated profile is not an omp provider. Never put its selectors in a native launch or switch. */
  #nativeRouting() {
    const { planner, workers, preferredAccounts, disabledAccounts, fallbackModels } = effectiveRouting(this.record, this.#host.settings);
    if (!nativeChoice(planner)) throw new Error('An isolated provider requires a direct text prompt.');
    return {
      planner,
      workers: workers.filter(nativeChoice),
      preferredAccounts: nativeAccounts(preferredAccounts),
      disabledAccounts: nativeAccounts(disabledAccounts),
      fallbackModels: fallbackModels.filter(nativeChoice),
    };
  }

  /** Where the session works now: an isolated one's copy changes over its life. */
  get #cwd() {
    return this.record.workspace?.cwd ?? this.#projectPath;
  }

  get status() {
    return this.#main.meta.status;
  }

  /** The `provider/id` the orchestrator is on, or ''. */
  get model() {
    return this.#main.meta.model;
  }

  /** The agents as they are now; unlike `snapshot` this reads nothing from disk. */
  get agents() {
    return [...this.#agents.values()].map(({ meta, transcript }) => ({ meta, items: transcript.items }));
  }

  get todos() {
    return this.#state.todos;
  }

  get requests() {
    return this.#state.requests;
  }

  get needsInput() {
    return this.#state.requests.length > 0 || [...this.#agents.values()].some(({ meta }) => meta.kind === 'webui' && meta.status === 'waiting');
  }

  get isBusy() {
    return [...this.#agents.values()].some(({ meta }) => isActive(meta.status));
  }

  /** Work under way, a question to the user, or a message that still has to go out: stopping omp now would lose it. */
  get hasWork() {
    return this.isBusy || this.needsInput || this.#state.queued.length > 0 || this.#switches.size > 0 || [...this.#agents.values()].some(agent => agent.held.length);
  }

  get #main() {
    return this.#agents.get('main')!;
  }

  #agent(id: string, kind: AgentMeta['kind']): Agent {
    let agent = this.#agents.get(id);
    if (!agent) {
      const meta: AgentMeta = { id, kind, role: '', task: '', model: '', status: 'idle', activity: '', tokens: 0, cost: 0 };
      agent = { meta, transcript: new Transcript(), metaChanged: true, held: [] };
      this.#agents.set(id, agent);
    }
    return agent;
  }

  #update(agent: Agent, change: Partial<AgentMeta>) {
    const before = agent.meta;
    const next = { ...before, ...change };
    if (change.status && change.status !== before.status) {
      if (change.status === 'running' && !isActive(before.status)) {
        next.startedAt = change.startedAt ?? Date.now();
        next.endedAt = undefined;
        next.rateLimited = false;
        // The last run's figure says nothing about this one.
        next.progressPercent = undefined;
      } else if (!isActive(change.status)) {
        next.endedAt = change.endedAt ?? Date.now();
        next.activity = '';
      }
    }
    agent.meta = next;
    agent.metaChanged = true;
    if (next.rateLimited && !before.rateLimited) this.#host.pet?.(this, next.id, 'limit');
    if (next.id !== 'main' && isActive(next.status) && !isActive(before.status)) this.#host.pet?.(this, next.id, 'delegation');
    if (isActive(before.status) && !isActive(next.status)) {
      this.#host.pet?.(this, next.id, 'stop');
      if (next.id !== 'main' && next.status === 'completed') this.#host.pet?.(this, next.id, 'handoff');
    }
    // New work brings a merged session back among the others.
    if (isActive(next.status) && !isActive(before.status)) this.#unfinalize();
    // A removed worker that starts again comes back.
    if (next.status === 'running' && !isActive(before.status) && this.#state.removed.includes(next.id)) {
      this.#setRemoved(this.#state.removed.filter(id => id !== next.id));
    }
    this.#schedule();
    if (next.status === before.status) return;
    if (next.id === 'main' && isActive(next.status) !== isActive(before.status)) {
      if (isActive(next.status)) {
        this.#finishedReply = false;
        this.record.completedAt = null;
      } else if (!next.rateLimited) finishWork(this.record, agent.transcript.items);
      this.#reportsHalted = false;
      this.timeReports();
    }
    // A message queued in omp is only delivered later, when the list written as it was sent may be outdated.
    if (next.kind === 'omp') this.#writeRoster();
    if (next.status === 'completed' || next.status === 'aborted') next.rateLimited = false;
    this.#host.changed();
    const pending = this.#switches.get(next.id);
    if (pending && !pending.steered && isActive(next.status) && !isActive(before.status)) {
      pending.started = true;
      this.#checkApplied(next.id, pending);
    } else if (pending?.steered && !isActive(next.status)) {
      // A run that ends without omp having confirmed the model will not confirm it any more. One the limit ended
      // is taken up again, now as a stopped worker.
      if (next.status === 'failed') this.#wake(next.id, pending);
      else pending.end(new Error('The worker stopped before omp confirmed the model'));
    }
    if (next.status === 'aborted') this.#dropHeld(agent);
    if (next.id === 'main' || !isActive(before.status) || isActive(next.status)) return;
    this.#refreshGit();
    // Deferred so the caller is done with this agent before the next message goes out. A rate-limited worker
    // keeps them: woken now it would only be refused again.
    if (next.status !== 'aborted' && !next.rateLimited && agent.held.length) {
      queueMicrotask(() => void this.#sendHeld(agent).catch(error => this.report(error)));
    }
  }

  #unfinalize() {
    delete this.record.finalized;
    delete this.record.mergedInto;
  }

  /** For a change to the files made outside this session's agents; one not loaded yet reads git when it is. */
  refreshGit() {
    if (this.#loaded) this.#refreshGit();
  }

  /** Never two at once; asked again meanwhile, it runs once more afterwards. */
  #refreshGit() {
    if (this.#gitRunning) {
      this.#gitAgain = true;
      return;
    }
    this.#gitRunning = true;
    const cwd = this.#cwd;
    const done = (git: GitInfo | null) => {
      this.#gitRunning = false;
      this.#setState({ git });
      this.#host.filesChanged(this);
      if (!this.#gitAgain) return;
      this.#gitAgain = false;
      this.#refreshGit();
    };
    execFile('git', ['status', '--porcelain=v2', '--branch'], { cwd, windowsHide: true, timeout: 5000, maxBuffer: 16 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, stdout) => {
      if (error) return done(null); // Not a repository, or no git.
      const git = parseGitStatus(stdout);
      // Null when it fails: the branch and the change counts still stand.
      void repoStats(cwd).then(stats => done({ ...git, ...stats }));
    });
  }

  #setRemoved(removed: string[]) {
    this.record.removed = removed;
    this.#setState({ removed });
  }

  #setState(change: Partial<SessionState>) {
    const asked = this.#state.requests.length;
    this.#state = { ...this.#state, ...change };
    this.#schedule();
    if (this.#state.requests.length !== asked) this.#host.changed();
  }

  #schedule() {
    this.#flushTimer ??= setTimeout(() => {
      this.#flushTimer = null;
      const patches: Record<string, AgentPatch> = {};
      for (const [id, agent] of this.#agents) {
        const reports = id === 'main' && this.#reportsChanged;
        if (!agent.metaChanged && !agent.transcript.changed && !reports) continue;
        patches[id] = { ...agent.transcript.takePatch(), meta: agent.metaChanged ? agent.meta : undefined, ...(reports && { reports: this.record.reports ?? [] }) };
        agent.metaChanged = false;
      }
      this.#reportsChanged = false;
      this.#host.push(this.record.id, this.#state, patches);
    }, FLUSH_MS);
  }

  async snapshot(): Promise<SessionSnapshot> {
    await this.#load();
    const { reports } = this.record;
    const agents = [...this.#agents.values()].map(({ meta, transcript }) => ({ meta, items: transcript.items, ...(meta.id === 'main' && reports && { reports }) }));
    return { id: this.record.id, ...this.#state, agents };
  }

  /** Reads the saved transcripts once, without starting omp. */
  #load() {
    this.#loaded ??= (async () => {
      const { sessionFile, forkFrom, tainted = false, assistants } = this.record;
      if (this.#isolatedPlanner) {
        this.#update(this.#main, { model: this.record.planner.model });
        this.#refreshGit();
        return;
      }
      this.#tainted = tainted;
      // A fork omp has not saved yet shows what it was forked from.
      const file = sessionFile ?? forkFrom;
      if (file && existsSync(file)) {
        const { agents, todos, webui } = await loadHistory(file);
        if (this.#isolatedPlanner) return;
        this.#tainted ||= webui || assistants.some(assistant => !assistant.private);
        // A prompt sent while this read the file already marked the orchestrator as running.
        const { status, activity, startedAt } = this.#main.meta;
        for (const { meta, transcript, contextTokens } of agents) this.#agents.set(meta.id, { meta, transcript, metaChanged: true, held: [], contextTokens });
        if (isActive(status)) Object.assign(this.#main.meta, { status, activity, startedAt, endedAt: undefined });
        this.#state.todos = todos;
      }
      this.#refreshGit();
      for (const assistant of assistants) {
        const agent = this.#assistantAgent(assistant);
        if (assistant.chat)
          void this.#follow(assistant).catch(() => {}); // `#follow` shows the failure in the transcript.
        else this.#update(agent, { status: 'failed' });
      }
    })();
    return this.#loaded;
  }

  // ---- Orchestrator

  #connect(): Promise<OmpClient> {
    if (this.#isolatedPlanner) return Promise.reject(new Error('An isolated provider requires a direct text prompt.'));
    if (this.#launch) return this.#launch.client;
    const launch = { controller: new AbortController(), ready: false } as Launch;
    const { signal } = launch.controller;
    if (this.#deleted) launch.controller.abort(CANCELLED);
    this.#launch = launch;
    launch.client = this.#start(launch).then(
      omp => {
        signal.throwIfAborted();
        launch.ready = true;
        return omp;
      },
      error => {
        if (this.#launch === launch) this.#launch = null;
        // A called-off omp fails in ways of its own.
        throw signal.aborted ? signal.reason : error;
      },
    );
    return launch.client;
  }

  /** Calls off a launch that is not over; false when there is none. */
  #cancelLaunch() {
    const launch = this.#launch;
    if (!launch || launch.ready) return false;
    this.#launch = null;
    launch.controller.abort(CANCELLED);
    const { omp } = launch;
    // Let go first, so that its exit is not taken for a failure.
    if (omp && this.#omp === omp) this.#omp = null;
    this.#cancelled = Promise.allSettled([this.#cancelled, launch.client, omp?.stop()]);
    if (isActive(this.status)) this.#update(this.#main, { status: 'idle' });
    return true;
  }

  async #start(launch: Launch): Promise<OmpClient> {
    const { signal } = launch.controller;
    // Taken now: once this launch is called off, `#cancelled` holds it too.
    const earlier = this.#cancelled;
    if (this.#closing) await this.#closing;
    await earlier;
    signal.throwIfAborted();
    await this.#load();
    signal.throwIfAborted();
    if (this.#isolatedPlanner) throw CANCELLED;
    if (this.#tainted) throw new Error('This session holds text written by Open WebUI, which no agent may read. Start a new session.');
    if (this.record.isolated && !this.record.workspace) {
      const { activity } = this.#main.meta;
      this.#update(this.#main, { activity: 'Setting up the isolated copy' });
      await this.#host.isolate(this);
      signal.throwIfAborted();
      this.#update(this.#main, { activity });
      // What was read so far is the project folder's.
      this.#refreshGit();
    }
    this.#outdated = false;
    const { id, approval, sessionFile, forkFrom, workersOff } = this.record;
    const route = this.#nativeRouting();
    const { planner, workers, preferredAccounts, disabledAccounts, fallbackModels } = route;
    const folder = join(this.#host.folder, 'sessions');
    mkdirSync(folder, { recursive: true });
    const promptFile = join(folder, `${id}.md`);
    this.#accountPolicies = await accountPolicies(this.#host.omp, this.#cwd, preferredAccounts);
    signal.throwIfAborted();
    const off = Object.keys(disabledAccounts).length > 0;
    let listed: ListedAccount[] = [];
    if (off || fallbackModels.length) {
      // Without the list no session may start while an account is off; the swapping only misses some providers.
      const list = listAccounts(this.#host.omp, this.#cwd);
      listed = await (off ? list : list.catch(() => []));
      signal.throwIfAborted();
    }
    listed = listed.filter(account => !ISOLATED_PROVIDER.test(account.provider));
    this.#allowed = allowedAccounts(listed, disabledAccounts);
    this.#providers = [...new Set(listed.map(account => account.provider))];
    this.#ownChains = fallbackModels.length ? await userChains(this.#host.omp, this.#cwd) : {};
    signal.throwIfAborted();
    if (this.#outdated) return this.#start(launch);
    this.#pool = poolOf({ workers, workersOff });
    this.#workersOff = !!workersOff;
    if (this.#sandbox && process.platform !== 'win32') throw new Error('ARKRIDE_NETWORK_SANDBOX=1 requires Windows. No agent was started.');
    const isolatedCount = this.#isolatedWorker ? this.record.workers.filter(isIsolated).length : 0;
    const isolatedOnly = this.#isolatedOnly;
    const hasAssistant = !this.#sandbox && this.#host.webui !== null && !this.#workersOff && !isolatedOnly;
    const merge = !this.#sandbox && !!this.record.merge;
    const project = this.record.workspace && this.#projectPath;
    const { maxWorkers } = this.#host.settings;
    writeFileSync(
      promptFile,
      orchestratorPrompt({
        hasAssistant,
        isolatedCount,
        isolatedOnly,
        browser: !!this.#host.browserTool,
        pool: this.#pool,
        asks: approval !== 'yolo',
        maxWorkers,
        workersOff: this.#workersOff,
        project,
        merge,
      }),
    );
    this.#writeOverlay(route);

    const args = ['--config', this.#overlayFile, '--append-system-prompt', promptFile, '--approval-mode', approval];
    this.#rosterFile = this.#workersOff || isolatedOnly ? '' : join(folder, `${id}.workers.json`);
    this.#writeRoster();
    args.push(...workerPoolArgs(join(folder, `${id}.pool.ts`), this.#pool, this.#rosterFile || null, !!this.#host.browserTool, this.#sandbox));
    args.push(...accessArgs(join(folder, `${id}.accounts.ts`), this.#allowed));
    args.push(...workerCheckArgs(join(folder, `${id}.check.ts`), this.#host.settings.workerTokenCheck));
    this.#requestFile = join(folder, `${id}.switch.json`);
    args.push(...recoveryArgs(join(folder, `${id}.switch.ts`), this.#requestFile));
    if (this.#sandbox) {
      // Restrict discovery at startup as well as calls: a hook alone cannot stop an MCP server starting.
      for (let index = 0; index < args.length; index++) if (args[index] === '-e') args[index] = '--trusted-extension';
      const tools = SANDBOX_TOOLS.filter(name => !(name === 'ask' && approval === 'yolo') && !(name === 'task' && (this.#workersOff || isolatedOnly)));
      args.push('--untrusted-project', '--cwd', this.#cwd, '--tools', tools.join(','), '--only-mcp', randomUUID());
    }
    if (planner.model) args.push('--model', planner.model);
    if (planner.thinking) args.push('--thinking', planner.thinking);
    if (sessionFile && existsSync(sessionFile)) args.push('--resume', sessionFile);
    else if (forkFrom && existsSync(forkFrom)) args.push('--fork', forkFrom);

    this.#stopping = false;
    // One that was let go of has nothing more to say about this session.
    const omp: OmpClient = new OmpClient({
      omp: this.#host.omp,
      cwd: this.#sandbox ? folder : this.#cwd,
      args,
      onFrame: frame => {
        if (this.#omp === omp) this.#frame(frame);
      },
      onExit: error => {
        if (this.#omp !== omp) return;
        if (this.#launch?.omp === omp) this.#launch = null;
        this.#exited(error);
      },
    });
    this.#omp = launch.omp = omp;
    try {
      await omp.start();
      signal.throwIfAborted();
      await Promise.all([
        omp.request({ type: 'set_subagent_subscription', level: 'events' }),
        omp.request({ type: 'set_event_filter', events: null, messageUpdates: 'delta' }),
        omp.request({
          type: 'set_host_tools',
          tools: [
            ...(this.#host.browserTool ? [BROWSER_TOOL] : []),
            ...(this.#sandbox ? [SANDBOX_TOOL] : []),
            ...(hasAssistant ? [ASSISTANT_TOOL] : []),
            ...(isolatedCount ? [ISOLATED_TOOL] : []),
            ...(project && merge ? [MERGE_TOOL] : []),
          ],
        }),
      ]);
      signal.throwIfAborted();
      await this.#refreshState();
    } catch (error) {
      if (this.#omp === omp) this.#omp = null;
      await omp.stop();
      throw error;
    }
    if (this.#outdated && !signal.aborted) {
      this.#omp = null;
      await omp.stop();
      signal.throwIfAborted();
      return this.#start(launch);
    }
    return omp;
  }

  get #overlayFile() {
    return join(this.#host.folder, 'sessions', `${this.record.id}.yml`);
  }

  /** omp re-reads this overlay before every spawn, so a new worker model applies to the next worker. JSON is valid YAML. */
  #writeOverlay({ planner, workers, fallbackModels } = this.#nativeRouting()) {
    const workersOff = this.record.workersOff || this.#isolatedOnly;
    const overrides: Record<string, string> = {};
    const pool = poolOf({ workers, workersOff });
    // An override would forbid choosing per task, so only a single model is set that way.
    if (workers.length === 1) for (const agent of ['task', 'sonic', 'scout']) overrides[agent] = selector(workers[0]!);
    // A reviewer weaker than the author is no review.
    const plannerModel = selector(planner);
    if (plannerModel) for (const agent of ['reviewer', 'security-reviewer']) overrides[agent] = plannerModel;
    const task = {
      maxConcurrency: workerCap(this.#host.settings.maxWorkers),
      // 0 takes the `task` tool and omp's delegation instructions away.
      maxRecursionDepth: workersOff ? 0 : MAX_DEPTH,
      completionProbe: workersOff ? undefined : false,
      agentModelOverrides: overrides,
      agentAccountPools: agentPools(this.#allowed, ['task', 'sonic', 'scout', 'reviewer', 'security-reviewer']),
      agentCompactionThresholdOverrides: { task: WORKER_SHAKE_AT, sonic: WORKER_SHAKE_AT, scout: WORKER_SHAKE_AT },
      ...(pool.length && { perCallModel: 'on', perCallModelAllow: workers.map(worker => worker.model) }),
    };
    // omp lets a `task` call name only a model that a role grants. Also written for a single model, so that
    // a worker started on it while there were several can still be revived.
    const modelRoles = Object.fromEntries(workers.map((worker, index) => [`arkride_worker_${index + 1}`, selector(worker)]));
    // A reused worker keeps growing. Shake drops old tool output, which stays readable, without a model call;
    // the later methods are omp's order for when that is not enough.
    // The token limit is the orchestrator's; `agentCompactionThresholdOverrides` wins for the workers.
    const compaction = { methodOrder: ['shake', 'remote', 'snapcompact', 'handoff', 'spotlight', 'smolscan', 'soft'], thresholdTokens: ORCHESTRATOR_SHAKE_AT };
    // omp leaves intents off for apps; the tool cards are titled with them.
    const auth = this.#accountPolicies && { accountPolicies: this.#accountPolicies };
    const advisor = this.record.advisor === undefined ? undefined : { enabled: this.record.advisor };
    const ask = this.record.approval === 'yolo' ? { enabled: false } : undefined;
    const providers = [...this.#providers, ...[planner, ...workers].flatMap(({ model }) => (model ? [model.slice(0, model.indexOf('/'))] : []))];
    const retry = retryOverlay(fallbackModels.map(selector), providers, this.#allowed, this.#ownChains);
    const async = workersOff ? undefined : { widgets: false };
    // Calls in a session are rarely more than five minutes apart, and a one-hour cache write costs 1.6 times a five-minute one.
    // Workers inherit this.
    writeFileSync(
      this.#overlayFile,
      JSON.stringify({
        task,
        async,
        modelRoles,
        providers: { cacheRetention: 'short' },
        compaction,
        tools: { intentTracing: true },
        ...WEB_POLICY,
        ...(this.#sandbox && SANDBOX_SETTINGS),
        auth,
        advisor,
        ask,
        retry,
      }),
    );
  }

  /** `keepAdvisor` after the user turned it on or off: the next omp starts the same way. */
  async #refreshState(keepAdvisor = false) {
    const omp = this.#omp!;
    const state = await omp.request<OmpState>({ type: 'get_state' });
    if (omp !== this.#omp || this.#isolatedPlanner) return;
    const { model, thinkingLevel, contextUsage } = state;
    const current = model && `${model.provider}/${model.id}`;
    if (this.#launch?.omp === omp) {
      this.#launch.model = current;
      this.#launch.thinking = thinkingLevel;
    }
    this.#update(this.#main, {
      ...(current && { model: current }),
      ...(thinkingLevel && { thinking: thinkingLevel }),
      ...(contextUsage?.contextWindow && { contextWindow: contextUsage.contextWindow }),
      ...(contextUsage && contextUsage.percent !== null && { contextPercent: contextUsage.percent }),
    });
    if (state.todoPhases) this.#setState({ todos: state.todoPhases });
    this.#advisorOn = state.advisorEnabled ?? false;
    if (keepAdvisor && state.advisorEnabled !== undefined) {
      this.record.advisor = state.advisorEnabled;
      this.#host.changed();
    }
    if (state.sessionFile && state.sessionFile !== this.record.sessionFile) {
      this.record.sessionFile = state.sessionFile;
      delete this.record.forkFrom;
      this.#host.changed();
    }
  }

  async #refreshStats() {
    const stats = await this.#omp?.request<OmpStats>({ type: 'get_session_stats' });
    if (!stats) return;
    const { input, output, cacheWrite } = stats.tokens;
    this.#update(this.#main, {
      cost: stats.cost,
      tokens: input + output + cacheWrite,
      contextPercent: stats.contextUsage?.percent ?? undefined,
      contextWindow: stats.contextUsage?.contextWindow ?? this.#main.meta.contextWindow,
    });
    // omp reports zero percent when it doesn't know the model's window.
    if (stats.contextUsage?.contextWindow !== 0) return stats.contextUsage?.percent;
  }

  #exited(error: Error) {
    this.#omp = null;
    // No side question outlives its process.
    this.#asides.clear();
    if (this.#report) this.#endReport(this.#report);
    for (const pending of this.#switches.values()) pending.end(new Error('omp stopped before the model was switched'));
    // A planned stop of an idle omp: anything at work by now is a prompt waiting for the next process.
    if (this.#closing) return;
    this.#interruptions++;
    this.#dropOutage();
    for (const agent of this.#agents.values()) {
      if (agent.meta.kind === 'webui' || agent.meta.kind === 'isolated') continue;
      agent.transcript.settle();
      if (isActive(agent.meta.status)) this.#update(agent, { status: 'aborted' });
      this.#dropHeld(agent); // Also those a finished worker still had waiting.
    }
    for (const [id, run] of this.#runs) if (run.hostCallId !== undefined || this.#agents.get(id)?.meta.kind !== 'isolated') run.controller.abort();
    if (!this.#stopping) {
      this.#main.transcript.notice('error', error.message);
      this.#update(this.#main, { status: 'failed' });
    }
    this.#setState({ requests: [], queued: [] });
    this.#endRun(error);
  }

  /** Shows a failure that has no caller to report it to. */
  report(error: Error) {
    this.#notice('error', error.message);
  }

  /** Tells the user something in the session. */
  note(text: string, markdown?: true) {
    this.#notice('info', text, markdown);
  }

  #notice(level: 'error' | 'info', text: string, markdown?: true) {
    // Reading the saved transcript replaces the one in memory, so that goes first.
    void this.#load()
      .catch(() => {})
      .then(() => {
        this.#main.transcript.notice(level, text, markdown);
        this.#schedule();
      });
  }

  /** Resolves once the run under way has ended by itself; rejects when it cannot, or the user steps in. */
  waitForEnd() {
    if (this.#deleted) return Promise.reject(new Error('This session no longer exists'));
    const run = (this.#run = Promise.withResolvers<void>());
    return run.promise;
  }

  /**
   * Sends `text` and resolves once the whole session has settled with nothing left to do, a wait for usage included.
   * Rejects when the run fails, omp goes, or the user takes over.
   */
  runToEnd(text: string) {
    if (hasIsolated(this.record)) return Promise.reject(new Error('An isolated provider requires a direct prompt from the main composer.'));
    if (isolatedCommand.test(text.trimStart())) return Promise.reject(new Error('Send /isolated directly from the main composer.'));
    const ended = this.waitForEnd();
    if (!this.#deleted) void this.prompt(text).catch((error: Error) => this.#endRun(error));
    return ended;
  }

  /** The user stepped in, with `text` when they sent one: `runToEnd` gives up, unless it was only a side question. */
  takeOver(text = '') {
    if (SIDE_QUESTION.test(text)) return;
    this.#interruptions++;
    this.#overflow = undefined;
    this.#endRun(new Error('You took over the session'));
  }

  /** How often the user stepped in or the run was cut off; `confirmMerge` compares it. */
  get interruptions() {
    return this.#interruptions;
  }

  /**
   * Holds the list a merge session's `finish` gave until the run ends, and resolves with the last one given. A call
   * during that wait only replaces the list, and gets nothing to wait for. `since`: `interruptions` when `finish`
   * was called, before anything it waited for.
   */
  confirmMerge(merged: string[], since: number): Promise<string[]> | undefined {
    if (since !== this.#interruptions || !isActive(this.#main.meta.status)) throw new Error('The user stepped in or the run ended, so nothing will be finalized. Call `finish` again.');
    if (this.#state.queued.length) throw new Error('The user has sent a message; read it first, then call `finish` again.');
    if (this.#finish) {
      this.#finish.merged = merged;
      return;
    }
    const finish = (this.#finish = { merged });
    return this.waitForEnd().then(() => finish.merged);
  }

  #endRun(error?: Error) {
    const run = this.#run;
    this.#finish = undefined;
    this.#run = undefined;
    if (error) run?.reject(error);
    else run?.resolve();
  }

  /** Ends the wait of `runToEnd` when nothing more will happen by itself. */
  #checkRun() {
    if (!this.#run) return;
    if (this.status === 'failed') this.#endRun(new Error('The run stopped with an error'));
    else if (!this.hasWork) this.#endRun();
    // A worker refused for usage keeps its messages until the user picks another model for it.
    else if (!this.isBusy && [...this.#agents.values()].some(({ meta, held }) => meta.rateLimited && held.length)) {
      this.#endRun(new Error('A worker stopped by a usage limit still has messages waiting for it'));
    }
  }

  /** Resume can restore a different model, and an idle process may still be on its last fallback. */
  async #preparePrompt(canRestart: boolean, signal: AbortSignal) {
    const warm = this.#launch?.ready;
    let omp = await this.#connect();
    if (this.#changingModel) await this.#changingModel;
    if (signal.aborted || this.#omp !== omp) throw CANCELLED;
    if (warm && this.record.planner.model) await this.#refreshState();
    for (;;) {
      if (signal.aborted || this.#omp !== omp) throw CANCELLED;
      if (canRestart && this.#outdated) {
        // A launch-only choice changed during the check. No run has begun, so keep the pending prompt.
        this.#launch = null;
        this.#omp = null;
        this.#cancelled = omp.stop();
        omp = await this.#connect();
        continue;
      }
      const { planner } = this.record;
      const { model, thinking } = this.#launch!;
      if (planner.model && (planner.model !== model || (planner.thinking && planner.thinking !== thinking))) {
        await this.#changePlanner(omp, planner, planner.model !== model);
        if (planner !== this.record.planner || (canRestart && this.#outdated)) continue;
      }
      if (signal.aborted || this.#omp !== omp) throw CANCELLED;
      return omp;
    }
  }

  async prompt(text: string, images: ImageAttachment[] = [], queue = false) {
    const command = isolatedCommand.exec(text.trimStart());
    if (command) {
      const task = command.input.slice(command[0].length).trim();
      if (!task) throw new Error('Give /isolated a task.');
      if (queue || images.length) throw new Error('/isolated accepts only direct text, without images or queueing.');
      return this.#startIsolated(task, 'worker', command[1]);
    }
    if (this.#isolatedPlanner && (queue || images.length)) throw new Error('An isolated provider accepts only direct text, without images or queueing.');
    if (/^\/clear\s*$/.test(text)) return this.#clear();
    if (this.#isolatedPlanner) {
      if (!text.trim() || text.trimStart().startsWith('/')) throw new Error('An isolated provider accepts only direct text, without commands.');
      return this.#startIsolated(text, 'main', this.record.planner.model);
    }
    if (!text.trimStart().startsWith('/')) {
      this.#isolatedStarts = 0;
      this.#isolatedFailed = new Set();
      this.#isolatedNotices = new Set();
    }
    return this.#nativePrompt(text, images, queue);
  }

  async #nativePrompt(text: string, images: ImageAttachment[] = [], queue = false) {
    if (this.#isolatedPlanner) throw new Error('An isolated provider requires a direct text prompt.');
    if (ISOLATED_SWITCH.test(text)) throw new Error('Select an isolated provider in the model picker.');
    if (MCP_COMMAND.test(text)) return this.#mcp(text, this.#main);
    const side = SIDE_QUESTION.exec(text);
    if (side) return this.#askAside(text.slice(side[0].length).trim());
    const { record } = this;
    if (!record.title) record.title = text.split('\n', 1)[0]!.slice(0, 80);
    record.updatedAt = Date.now();
    const wasActive = isActive(this.status);
    if (!wasActive) this.#overflow = undefined;
    const canRestart = !wasActive && !this.hasWork;
    clearTimeout(this.#idleTimer);
    this.#update(this.#main, { status: 'running', activity: this.#omp ? 'Thinking' : 'Starting omp' });
    // Sent before the stopped run has ended: it is timed again, from the same start.
    if (this.#reportsHalted) {
      this.#reportsHalted = false;
      this.timeReports();
    }
    this.#host.changed();
    if (!wasActive) {
      const controller = new AbortController();
      this.#preparing = { controller, client: this.#preparePrompt(canRestart, controller.signal) };
    }
    const preparing = this.#preparing;
    try {
      const omp = await (preparing?.client ?? this.#connect());
      if (preparing?.controller.signal.aborted) return;
      if (this.#preparing === preparing) this.#preparing = null;
      this.#writeRoster();
      const reply = await omp.request<{ agentInvoked?: boolean } | undefined>({
        type: 'prompt',
        message: text,
        images: images.length ? images.map(image => ({ type: 'image', ...image })) : undefined,
        streamingBehavior: queue ? 'followUp' : 'steer',
      });
      if (reply?.agentInvoked === false) {
        // Before the process may be stopped below.
        if (ADVISOR_TOGGLE.test(text)) await this.#refreshState(true);
        this.#showWait(); // A command does not end a wait for usage.
        if (!wasActive) {
          this.#update(this.#main, { status: 'idle' });
          this.#checkRun();
          this.#stopWhenIdle();
        }
        // A command may have changed the model, the plan or the session file.
        void this.#refreshState().catch(() => {}); // The exit handler reports a lost process.
        // `/shake` raises no compaction event. Unlike the state, the stats also clear a figure that is unknown.
        void this.#refreshStats().catch(() => {});
      }
    } catch (error) {
      if (this.#preparing === preparing) this.#preparing = null;
      if (error === CANCELLED || preparing?.controller.signal.aborted) return; // Whoever called it off has settled the status.
      this.#main.transcript.notice('error', (error as Error).message);
      this.#update(this.#main, { status: 'failed' });
      this.#endRun(error as Error);
    }
  }

  async #startIsolated(task: string, target: 'main' | 'worker' | HostToolCall, requested?: string) {
    if (this.#sandbox) throw new IsolatedDispatchFailure('/isolated is unavailable in the network sandbox.');
    const hostCall = typeof target === 'object' ? target : undefined;
    const main = target === 'main';
    const { record } = this;
    const assigned = record.workers;
    if (hostCall) {
      // Check the live assignment, not just the tools this process started with.
      if (!this.#isolatedWorker || record.workersOff || !this.#launch?.ready || this.#outdated || this.#stopping || !isActive(this.status))
        throw new IsolatedDispatchFailure('Isolated worker unavailable.');
    } else {
      const before = this.#interruptions;
      if (this.#closing) await this.#closing;
      await this.#load();
      if (this.#deleted || before !== this.#interruptions || (main ? requested !== record.planner.model : assigned !== record.workers)) throw CANCELLED;
      if (!main && record.workersOff) throw new Error('Workers are off in this session. Turn them on to use /isolated.');
      if (this.hasWork) throw new Error('This session is busy. Wait for it to finish before starting an isolated run.');
    }
    if (record.isolated || record.workspace || record.merge) throw new IsolatedDispatchFailure('/isolated cannot work in an isolated copy or merge session.');

    const approved = this.#host.isolatedIds?.(this.#cwd) ?? [];
    let provider: string | undefined;
    if (main) provider = isolatedId(record.planner.model);
    else if (requested !== undefined) provider = isolatedId(isolatedModel(requested));
    else {
      const workers = record.workers.filter(isIsolated);
      const index = hostCall?.arguments.providerIndex;
      if (!hostCall && !workers.length && approved.length === 1) provider = approved[0];
      else if (workers.length === 1 && (index === undefined || (typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= MAX_WORKERS))) provider = isolatedId(workers[0]!.model);
      else if (typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= workers.length) provider = isolatedId(workers[index - 1]!.model);
      else throw new IsolatedDispatchFailure('Select a valid isolated provider using providerIndex.');
    }
    if (!provider || !approved.includes(provider)) throw new IsolatedDispatchFailure('Isolated provider unavailable for this project.');

    if (main) this.#isolatedStarts = 0;
    const key = hostCall ? JSON.stringify([provider, task.trim().replace(/\s+/g, ' ')]) : undefined;
    const failed = this.#isolatedFailed;
    if (key !== undefined) {
      if (failed.has(key)) throw new IsolatedDispatchFailure('This isolated task already failed in this turn.');
      if (this.#isolatedActive.has(key)) throw new IsolatedDispatchFailure('This isolated task is already running.');
      this.#reserveIsolated(1);
      this.#isolatedActive.add(key);
    }
    const { agent, run } = this.#registerIsolated(task, provider, main, hostCall?.toolCallId, hostCall?.id);
    const done = this.#runIsolated(agent, run.controller.signal, provider, undefined, !!hostCall);
    run.done = done;
    if (key !== undefined) {
      try {
        const result = await done;
        if (result.status === 'failed') {
          failed.add(key);
          throw new IsolatedDispatchFailure(result.error ?? 'Isolated worker did not complete.');
        }
        if (result.status === 'aborted') throw new IsolatedDispatchFailure('Isolated worker stopped.');
      } finally {
        this.#isolatedActive.delete(key);
      }
    }
  }

  #reserveIsolated(count: number, limit = MAX_WORKERS) {
    const cap = Math.min(limit, workerCap(this.#host.settings.maxWorkers));
    let active = 0;
    for (const { meta } of this.#agents.values()) {
      if (meta.kind !== 'main' && isActive(meta.status)) active++;
    }
    if (active + count > cap) throw new IsolatedDispatchFailure('Isolated worker concurrency limit reached.');
    if (this.#isolatedStarts + count > MAX_WORKERS) throw new IsolatedDispatchFailure('Isolated worker turn limit reached.');
    this.#isolatedStarts += count;
  }

  #registerIsolated(task: string, provider: string, main: boolean, parentCallId?: string, hostCallId?: string) {
    const agent = main ? this.#main : this.#agent(`Isolated-${randomUUID()}`, 'isolated');
    const run: HostRun = { controller: new AbortController(), hostCallId };
    this.#runs.set(agent.meta.id, run);
    const { record } = this;
    record.title ||= main ? task.split('\n', 1)[0]!.slice(0, 80) : 'Isolated worker';
    record.updatedAt = Date.now();
    agent.transcript.message({ role: 'user', content: task, timestamp: record.updatedAt });
    this.#update(agent, { role: main ? '' : 'Restricted worker', model: isolatedModel(provider), thinking: '', task, parentCallId, status: 'running', activity: 'Starting' });
    if (!main) this.#notice('info', 'Isolated worker started. Follow its progress in Workers.');
    return { agent, run };
  }

  #isolatedDelegation(provider: string, parent: AbortSignal): IsolatedDelegation {
    const { projectId } = this.record;
    const cwd = this.#cwd;
    const limit = workerCap(this.#host.settings.maxWorkers);
    return {
      limit,
      run: async (tasks, signal, toolCallId, child) => {
        const { record } = this;
        if (this.#deleted || parent.aborted || signal.aborted || this.#runs.get('main')?.controller.signal !== parent || !isActive(this.status)) throw CANCELLED;
        if (
          record.workersOff ||
          record.isolated ||
          record.workspace ||
          record.merge ||
          record.projectId !== projectId ||
          this.#cwd !== cwd ||
          isolatedId(record.planner.model) !== provider ||
          !this.#host.isolatedIds?.(cwd).includes(provider)
        )
          throw new Error('Isolated worker unavailable.');
        if (!tasks.length || tasks.some(task => typeof task !== 'string' || !task.trim())) throw new Error('Invalid isolated worker tasks.');
        this.#reserveIsolated(tasks.length, limit);
        // Register the entire batch before invoking even the first child.
        const batch = tasks.map(task => this.#registerIsolated(task, provider, false, toolCallId));
        return Promise.all(
          batch.map(({ agent, run }) => {
            run.parent = parent;
            const combined = AbortSignal.any([parent, signal, run.controller.signal]);
            const done = this.#runIsolated(agent, combined, provider, child);
            run.done = done;
            return done;
          }),
        );
      },
    };
  }

  #reviewChange(isolatedChange: NonNullable<UiRequest['isolatedChange']>, signal: AbortSignal) {
    if (signal.aborted || this.#stopping || this.#deleted) return Promise.resolve(false);
    const id = `${REVIEW_PREFIX}${randomUUID()}`;
    const title = 'Review isolated worker change';
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const cancel = () => finish(false);
    const finish = (approved: boolean) => {
      signal.removeEventListener('abort', cancel);
      this.#reviews.delete(id);
      this.#setState({ requests: this.requests.filter(request => request.id !== id) });
      resolve(approved && !signal.aborted && !this.#stopping && !this.#deleted);
    };
    this.#reviews.set(id, finish);
    signal.addEventListener('abort', cancel, { once: true });
    this.#setState({ requests: [...this.requests, { id, method: 'confirm', title, approval: true, isolatedChange }] });
    this.#host.attention(this, title);
    return promise;
  }

  async #runIsolated(agent: Agent, signal: AbortSignal, provider: string, child?: IsolatedChild, hostCall = false) {
    const { id, task } = agent.meta;
    let finalMessage: Message | undefined;
    let text = '';
    const onEvent = (event: AgentEvent) => {
      if (signal.aborted || event.type === 'retry_fallback_applied') return;
      if (child) {
        if (event.type === 'message_start' || event.type === 'tool_execution_start') finalMessage = undefined;
        if (event.type === 'message_end') finalMessage = event.message;
      }
      // The isolated process echoes its prefixed prompt. Only show the original task.
      if (event.type === 'message_end' && event.message.role === 'user') return;
      this.#workerEvent(agent, event);
    };
    let status: 'completed' | 'failed' | 'aborted' = 'completed';
    let failure = 'Isolated worker did not complete.';
    const reviews = hostCall ? new AbortController() : undefined;
    try {
      if (child) {
        signal.throwIfAborted();
        await child(task, signal, onEvent);
        if (!signal.aborted) {
          text = isolatedAnswer(finalMessage);
          if (!text.trim()) status = 'failed';
        }
      } else {
        const delegation = agent === this.#main && !this.record.workersOff ? this.#isolatedDelegation(provider, signal) : undefined;
        await (this.#host.runIsolated ?? runIsolated)(
          this.#cwd,
          task,
          signal,
          onEvent,
          this.record.approval,
          provider,
          delegation,
          reviews ? (proposal, pending) => this.#reviewChange(proposal, AbortSignal.any([signal, pending, reviews.signal])) : undefined,
        );
      }
    } catch (error) {
      if (!signal.aborted) {
        status = 'failed';
        if (!child && (error instanceof IsolatedFailure || (!hostCall && error instanceof Error))) failure = error.message || failure;
        agent.transcript.notice('error', failure);
      }
    } finally {
      reviews?.abort();
    }
    this.#runs.delete(id);
    // Even on an unexpected exit, wait for this parent's children to shut down.
    if (agent === this.#main && this.#runs.size) {
      const pending = [...this.#runs.values()].filter(run => run.parent === signal);
      for (const run of pending) run.controller.abort();
      await Promise.all(pending.map(run => run.done));
    }
    if (signal.aborted) status = 'aborted';
    agent.transcript.settle();
    this.record.updatedAt = Date.now();
    if (agent === this.#main) {
      const completed = status === 'completed';
      this.record.completedAt = completed ? this.record.updatedAt : null;
      this.#update(agent, { status: completed ? 'idle' : status, task: '', rateLimited: false });
      this.#refreshGit();
      if (completed) {
        this.#host.pet?.(this, 'main', 'complete');
        this.#host.attention(this, 'The orchestrator is done', 'completion');
      } else if (status === 'failed') this.#host.attention(this, 'The orchestrator stopped with an error');
    } else {
      this.#update(agent, { status });
      if (!hostCall || status === 'completed') this.#notice(status === 'failed' ? 'error' : 'info', `Isolated worker ${status}. See Workers for details.`);
    }
    this.#checkRun();
    if (this.#omp && !this.#stopping && !this.hasWork) this.#stopWhenIdle();
    return { status, text: status === 'completed' ? text : '', ...(hostCall && status === 'failed' ? { error: failure } : {}) };
  }

  /** `/clear`. omp refuses while a response streams; the rejection gives the draft back. */
  async #clear() {
    if ([...this.#agents.values()].some(({ meta }) => meta.kind === 'isolated' && isActive(meta.status))) throw new Error('Stop the isolated worker before using /clear.');
    if (this.#isolatedPlanner) {
      if (this.hasWork) throw new Error('Stop the isolated run before using /clear.');
      delete this.record.sessionFile;
      delete this.record.forkFrom;
    } else {
      const omp = await this.#connect();
      await omp.request({ type: 'clear_context' });
    }
    // A report on the cleared conversation is of no use either.
    this.#reportsHalted = true;
    this.timeReports();
    // The next message names the new conversation: the model takes the first one it sees for the title.
    this.record.title = '';
    this.record.completedAt = null;
    delete this.record.suggestions;
    delete this.record.summary;
    // Clearing the transcript does not undo edits or resolve unfinished work.
    this.record.openItems = this.record.openItems?.map(({ source, ...item }) => item);
    this.#setState({ todos: [] });
    this.#unfinalize();
    for (const agent of this.#agents.values()) if (agent.meta.progressPercent !== undefined) this.#update(agent, { progressPercent: undefined });
    if (this.record.reports) this.#setReports(undefined);
    else this.#host.changed();
    // Nothing is left to go on with.
    if (this.#outage?.at) this.#update(this.#main, { status: 'idle' });
    this.#dropOutage();
    this.#main.transcript.clear();
    this.#schedule();
    if (this.#omp && !this.isBusy) this.#stopWhenIdle();
  }

  /** `/btw`: the answer arrives later as a `btw_record` frame. It goes before a progress report under way. */
  async #askAside(question: string) {
    if (!question) throw new Error('Write the question after /btw');
    this.#asking++;
    try {
      const report = this.#report;
      if (report) {
        this.#cancelReport();
        await report.done.promise;
        if (this.#stopping) throw CANCELLED; // It ended because the session was stopped.
      }
      const omp = await this.#connect();
      await omp.request({ type: 'btw', question });
    } finally {
      this.#asking--;
    }
    if (!this.isBusy) this.#stopWhenIdle();
  }

  #btwRecord({ id, question, answer, status, error }: Extract<Frame, { type: 'btw_record' }>['record']) {
    const report = this.#report;
    // Claimed by its `running` frame: the response and even the end may arrive in the same read, before the request resolves.
    if (report && !report.id && status === 'running' && question === PROGRESS_QUESTION) {
      report.id = id;
      if (report.cancelled) this.#sendCancel(id);
    }
    if (report && report.id === id) {
      if (status !== 'running') this.#endReport(report, status === 'complete' ? answer : '');
      return;
    }
    if (status === 'running') {
      this.#asides.add(id);
      return;
    }
    this.#asides.delete(id);
    if (status === 'complete') this.#main.transcript.notice('info', `Side question: ${question}\n\n${answer}`);
    else this.#main.transcript.notice('error', `Side question failed: ${error ?? status}`);
    this.#schedule();
  }

  // ---- Progress reports

  /**
   * Times the next report, every `progressReportMinutes` from the start of the orchestrator's run. With reports off,
   * halted or no run, drops the one under way. Also for when the setting changed.
   */
  timeReports() {
    clearTimeout(this.#reportTimer);
    const minutes = this.#host.settings.progressReportMinutes;
    const { status, startedAt } = this.#main.meta;
    if (this.#isolatedPlanner || !minutes || this.#reportsHalted || !isActive(status) || startedAt === undefined) return this.#cancelReport();
    const every = minutes * 60_000;
    const due = startedAt + (Math.floor((Date.now() - startedAt) / every) + 1) * every;
    const wait = () => {
      this.#reportTimer = setTimeout(() => {
        if (Date.now() < due) return wait(); // A timer may fire a moment early.
        this.timeReports();
        void this.#askProgress();
      }, due - Date.now());
    };
    wait();
  }

  /** Asks omp beside the run, with no prompt or steer. The answer arrives as `btw_record` frames. */
  async #askProgress() {
    const omp = this.#omp;
    // The user's own side questions go first. A wait, for usage or for the user, has nothing new to tell.
    if (!omp || this.#report || this.#asking || this.#asides.size || this.#outage || this.needsInput) return;
    const report: PendingReport = { startedAt: this.#main.meta.startedAt!, cancelled: false, done: Promise.withResolvers() };
    this.#report = report;
    try {
      await omp.request({ type: 'btw', question: PROGRESS_QUESTION, inject: false });
    } catch {
      this.#endReport(report); // Refused, or omp is gone: the next one comes in its time.
    }
  }

  /** Its answer is no longer wanted. Without a record id yet, omp is told once the `running` frame gives one. */
  #cancelReport() {
    const report = this.#report;
    if (!report || report.cancelled) return;
    report.cancelled = true;
    if (report.id) this.#sendCancel(report.id);
  }

  #sendCancel(recordId: string) {
    void this.#omp?.request({ type: 'btw_cancel', recordId }).catch(() => {}); // The exit handler reports a lost process.
  }

  /** omp is done with `report`; a blank or unwanted answer is not kept. */
  #endReport(report: PendingReport, answer = '') {
    if (this.#report !== report) return;
    this.#report = null;
    report.done.resolve();
    const { percent, text } = splitProgress(answer);
    if (report.cancelled || !text) return;
    if (percent !== undefined) this.#update(this.#main, { progressPercent: percent });
    // A report with no estimate of its own shows the one at hand.
    const known = this.#main.meta.progressPercent;
    this.#setReports([...(this.record.reports ?? []), { startedAt: report.startedAt, at: Date.now(), text, ...(known !== undefined && { percent: known }) }]);
  }

  /**
   * An agent's own todo list is its progress, and the orchestrator's is also the session's plan. Only live events
   * count: a saved list may be an earlier run's.
   */
  #todoProgress(agent: Agent, event: AgentEvent) {
    const phases = todosOf(event);
    if (!phases) return;
    if (agent === this.#main) {
      this.#setState({ todos: phases });
      if (trackWork(this.record, phases)) this.#host.changed();
    }
    this.#update(agent, { progressPercent: todoPercent(phases) });
  }

  #setReports(reports: ProgressReport[] | undefined) {
    this.record.reports = reports;
    this.#reportsChanged = true;
    this.#schedule();
    this.#host.changed();
  }

  /** `/mcp`, typed for the orchestrator or for a worker; its output goes to `agent`. */
  async #mcp(text: string, agent: Agent) {
    const subcommand = MCP_COMMAND.exec(text)![1] ?? '';
    // omp acknowledges `reload` over RPC without doing it (seen with omp 19.8).
    if (subcommand === 'reload' || subcommand === 'reconnect') {
      agent.transcript.notice('info', 'omp cannot reload MCP servers while it runs for Arkride, so Arkride restarts it: now if the session is idle, else once it finishes.');
      this.#schedule();
      this.#host.mcpChanged();
      return;
    }
    const omp = await this.#connect();
    this.#outputTo = agent;
    try {
      await omp.request({ type: 'prompt', message: text, streamingBehavior: 'steer' });
    } finally {
      this.#outputTo = null;
    }
    if (/^(?:add|remove|enable|disable|reauth|unauth)$/.test(subcommand)) this.#host.mcpChanged();
    else if (!this.isBusy) this.#stopWhenIdle();
  }

  setAdvisor(on: boolean) {
    if (on && this.#isolatedPlanner) throw new Error('The advisor is unavailable with an isolated provider.');
    this.record.advisor = on;
    this.#host.changed();
    this.reload();
  }

  /** WATCHDOG.yml was saved: omp reads it when it starts. */
  advisorChanged() {
    if (this.record.advisor ?? this.#advisorOn) this.reload();
  }

  /** The record of a copy of this session; its first omp forks the transcript. */
  async fork(): Promise<SessionRecord> {
    await this.#load();
    if (this.hasWork) throw new Error('This session is still working');
    const { projectId, title, planner, workers, workersOff, approval, isolated, advisor, removed, sessionFile, forkFrom, reports, suggestions, summary } = this.record;
    const source = sessionFile ?? forkFrom;
    if (!source || !existsSync(source)) throw new Error('This session has nothing saved yet');
    return {
      id: randomUUID(),
      projectId,
      title: title && `Fork of ${title}`,
      updatedAt: Date.now(),
      completedAt: null,
      planner,
      workers,
      workersOff,
      ...(this.record.routing && { routing: this.record.routing }),
      approval,
      isolated,
      advisor,
      removed,
      forkFrom: source,
      assistants: [],
      ...(reports && { reports }),
      ...(suggestions && { suggestions }),
      ...(summary && { summary }),
      ...(this.record.openItems && { openItems: this.record.openItems }),
      ...(this.#tainted && { tainted: true }),
    };
  }

  /** Ends omp, if one runs or is starting, and resolves once it is gone. The next prompt starts another. */
  async close() {
    this.#close();
    await this.#closing;
  }

  /** omp reads its MCP servers, advisors and Arkride's worker models when it starts, so it restarts: now when idle, else once it settles. */
  reload() {
    if (!this.#launch) return;
    this.#outdated = true;
    if (this.#launch.ready && !this.hasWork) this.#close();
  }

  #stopWhenIdle() {
    clearTimeout(this.#idleTimer);
    if (this.#outdated && !this.hasWork) this.#close();
    else {
      this.#idleTimer = setTimeout(() => {
        if (!this.hasWork) this.#close();
      }, IDLE_STOP_MS);
    }
  }

  #close() {
    if (this.#closing) return;
    this.#closing = this.stop().finally(() => {
      this.#closing = null;
    });
    this.#launch = null; // What comes next starts a new omp, once this one is gone.
  }

  /** Takes back a message that was not delivered yet; `workerId` null is the orchestrator. */
  async unqueue(workerId: string | null, { text, queue }: QueuedMessage): Promise<{ removed: boolean; images: ImageAttachment[] }> {
    if (workerId === null) {
      const reply = await this.#omp?.request<{ removed: boolean; images?: ImageAttachment[] }>({ type: 'remove_queued_message', message: text, queue });
      return { removed: reply?.removed ?? false, images: reply?.images?.map(({ mimeType, data }) => ({ mimeType, data })) ?? [] };
    }
    const agent = this.#agents.get(workerId);
    const index = agent?.held.findIndex(message => message.text === text) ?? -1;
    if (index < 0) return { removed: false, images: [] };
    const [{ images }] = agent!.held.splice(index, 1) as [Agent['held'][number]];
    this.#showHeld(agent!);
    return { removed: true, images };
  }

  /** Stops the orchestrator's turn. Workers keep running until they are stopped themselves. */
  async abort() {
    const recovering = this.#overflow !== undefined && this.#overflow !== 'attempted';
    this.takeOver();
    const main = this.#runs.get('main');
    if (main) {
      main.controller.abort();
      await main.done;
      return;
    }
    const outage = this.#outage;
    this.#reportsHalted = true;
    this.timeReports();
    this.#dropOutage();
    // What the user stops is not waited out.
    this.#update(this.#main, { rateLimited: false });
    // No prompt has reached omp during the idle model check, so there is no run to abort.
    if (this.#preparing) {
      this.#preparing.controller.abort();
      this.#preparing = null;
      if (!this.#cancelLaunch()) {
        this.#update(this.#main, { status: 'idle' });
        this.#stopWhenIdle();
      }
    } else if (!this.#cancelLaunch()) await this.#omp?.request({ type: 'abort' });
    if (!outage && !recovering) return;
    // omp may have no run left whose end would say so.
    if (outage?.at) this.#main.transcript.notice('info', 'Stopped waiting for the usage to reset.');
    this.#update(this.#main, { status: 'idle' });
    this.#stopWhenIdle();
  }

  answer(requestId: string, answer: UiAnswer) {
    if (typeof requestId !== 'string') return;
    if (requestId.startsWith(REVIEW_PREFIX)) {
      this.#reviews.get(requestId)?.(isDeepStrictEqual(answer, { confirmed: true }));
      return;
    }
    this.#omp?.send({ type: 'extension_ui_response', id: requestId, ...answer });
    this.#setState({ requests: this.#state.requests.filter(request => request.id !== requestId) });
  }

  async assign(planner: ModelChoice, workers: ModelChoice[], workersOff?: boolean, routing: SessionRouting | undefined = this.record.routing) {
    ({ planner, workers, routing } = dropWebuiModels({ planner, workers, routing }));
    const switchIsolation = (this.#isolatedPlanner || isIsolated(planner)) && planner.model !== this.record.planner.model;
    const switchWorkers = !isDeepStrictEqual(this.record.workers.filter(isIsolated), workers.filter(isIsolated));
    // Native launches keep their current overlay. reload() disables host delegation until the next launch.
    if (switchIsolation || switchWorkers) {
      if (this.hasWork) {
        const direct = [...this.#runs].some(([id, run]) => run.hostCallId === undefined && this.#agents.get(id)?.meta.kind === 'isolated');
        if (switchIsolation || this.#isolatedPlanner || direct || this.#stopping || !this.#launch) throw new Error('Wait for the session to finish before switching isolated providers.');
      }
      const added = workers.filter(choice => isIsolated(choice) && !this.record.workers.some(previous => previous.model === choice.model));
      if (switchIsolation && isIsolated(planner)) added.push(planner);
      if (added.length) {
        const approved = this.#host.isolatedIds?.(this.#cwd) ?? [];
        for (const choice of added) {
          const id = isolatedId(choice.model);
          if (!id || !approved.includes(id)) throw new Error('Isolated provider unavailable for this project.');
        }
      }
    }
    const wasIsolatedOnly = this.#isolatedOnly;
    const changed = selector(planner) !== selector(this.record.planner);
    const policyChanged = !isDeepStrictEqual(routing, this.record.routing);
    Object.assign(this.record, { planner, workers, workersOff, routing });
    if (switchIsolation) {
      if (this.#launch) this.#close();
      // A session opened on an isolated provider skipped the native history and its trust check.
      if (!this.#isolatedPlanner && (this.record.sessionFile || this.record.forkFrom)) this.#loaded = null;
      this.#refusedModel = '';
      this.#dropOutage();
      this.#update(this.#main, { ...planner, contextPercent: undefined, contextWindow: undefined, tokens: 0, cost: 0 });
      this.#host.changed();
      await this.#closing;
      return;
    }
    this.#host.changed();
    if (!this.#launch) return;
    if (!this.#launch.ready) return this.reload();
    // Until the restart, omp keeps the overlay that matches its prompt and extension.
    if (
      policyChanged ||
      switchWorkers ||
      (changed && !planner.model) ||
      !!workersOff !== this.#workersOff ||
      wasIsolatedOnly !== this.#isolatedOnly ||
      poolOf({ workers: workers.filter(nativeChoice), workersOff }).join() !== this.#pool.join()
    )
      this.reload();
    else if (!this.#outdated) this.#writeOverlay();
    const omp = this.#omp;
    if (!omp || this.#closing || this.#preparing || !changed || !planner.model) return;
    while (this.#changingModel) await this.#changingModel;
    if (this.#omp !== omp || this.#preparing || selector(this.record.planner) !== selector(planner)) return;
    await this.#changePlanner(omp, planner, planner.model !== this.#launch?.model || !planner.thinking);
    if (selector(this.record.planner) !== selector(planner)) return;
    // Another model was chosen rather than waiting: it goes on now.
    if (this.#outage?.at) {
      this.#dropOutage();
      await this.#nativePrompt(CONTINUE_PROMPT);
    }
  }

  /** The session is being deleted: no omp starts for it again. */
  delete() {
    this.#deleted = true;
    return this.stop();
  }

  async stop() {
    this.#interruptions++;
    this.#overflow = undefined;
    this.#endRun(new Error('The session was closed'));
    this.#preparing?.controller.abort();
    this.#preparing = null;
    this.#cancelLaunch();
    this.#stopping = true;
    clearTimeout(this.#idleTimer);
    clearTimeout(this.#reportTimer);
    this.#cancelReport();
    this.#dropOutage();
    for (const pending of this.#switches.values()) pending.end(new Error('The session was closed'));
    const workers: Promise<unknown>[] = [];
    for (const { controller, done } of this.#runs.values()) {
      controller.abort();
      if (done) workers.push(done);
    }
    await Promise.all([this.#omp?.stop(), this.#cancelled, ...workers]);
  }

  async #recoverContext(omp: OmpClient, handoffRejected: boolean) {
    const since = this.#interruptions;
    this.#overflow = 'handoff';
    const current = () => omp === this.#omp && since === this.#interruptions && this.#overflow === 'handoff';
    this.#update(this.#main, { status: 'running', activity: 'Trimming a full context' });
    try {
      // Leave a quarter window for estimation error and the next reply.
      const hasRoom = (percent: number | null | undefined) => typeof percent === 'number' && percent >= 0 && percent <= 75;
      let percent: number | null | undefined;
      for (const message of ['/shake', '/shake thinking']) {
        const reply = await omp.request<{ agentInvoked?: boolean }>({ type: 'prompt', message });
        if (!current()) return;
        if (reply?.agentInvoked !== false) throw new Error('omp did not confirm the context trim');
        percent = await this.#refreshStats();
        if (!current()) return;
        if (hasRoom(percent)) break;
      }
      if (!hasRoom(percent)) {
        if (!handoffRejected) {
          this.#update(this.#main, { activity: 'Handing off a full context' });
          try {
            await omp.request({ type: 'handoff' });
          } catch (error) {
            if (!RECOVERABLE_HANDOFF_ERROR.test((error as Error).message)) throw error;
            handoffRejected = true;
          }
          if (!current()) return;
        }
        if (handoffRejected) {
          this.#update(this.#main, { activity: 'Compacting a full context' });
          const result = await omp.request<{ summary: string }>({ type: 'compact' });
          if (!current()) return;
          if (!result?.summary?.trim()) throw new Error('omp did not confirm context compaction');
          percent = await this.#refreshStats();
          if (!current()) return;
          if (!hasRoom(percent)) throw new Error('Could not confirm enough room to resume after compaction');
        }
      }
      this.#overflow = 'resuming';
      void this.#refreshState().catch(() => {}); // The exit handler reports a lost process.
      await omp.request({ type: 'resume' });
    } catch (error) {
      if (omp !== this.#omp || since !== this.#interruptions) return;
      this.#overflow = 'attempted';
      this.#main.transcript.notice('error', (error as Error).message);
      this.#update(this.#main, { status: 'failed' });
      this.#settled();
    }
  }

  #frame(frame: Frame) {
    switch (frame.type) {
      case 'prompt_result':
        if (this.#outage?.at) {
          // Arkride cut omp's own wait short, or a message sent meanwhile started no run.
          this.#main.transcript.settle();
          this.#showWait();
        } else if (frame.status === 'error') {
          if (this.#overflow) this.#overflow = 'attempted';
          const message = frame.error?.message ?? '';
          const handoffRejected = RECOVERABLE_HANDOFF_ERROR.test(message);
          const overflow = handoffRejected || /context_length_exceeded|maximum context length/i.test(message);
          if (overflow && this.#omp && isActive(this.status) && !this.#reportsHalted && !this.#stopping && !this.#overflow) {
            this.#finishedReply = false;
            this.#overflow = { handoffRejected };
            if (frame.sessionSettled) void this.#recoverContext(this.#omp, handoffRejected);
            return;
          }
          this.#main.transcript.notice('error', frame.error?.message ?? 'The prompt failed');
          this.#update(this.#main, { status: 'failed' });
          // Before the agent ran, no `session_settled` follows. After a usage limit one does, and it may be waited out.
          if (frame.sessionSettled && !this.#main.meta.rateLimited) this.#checkRun();
        } else if (frame.status === 'aborted' && frame.sessionSettled) {
          // Unsettled, it is only a queued message taken back while the run goes on.
          this.#main.transcript.settle();
          this.#schedule();
          // `/fresh` and `/session delete` end here with no `session_settled`, and may have switched the session file.
          if (isActive(this.status)) this.#update(this.#main, { status: 'idle' });
          this.#endRun(new Error('The run was stopped'));
          this.#stopWhenIdle();
          void this.#refreshState().catch(() => {}); // The exit handler reports a lost process.
        }
        return;
      case 'session_settled':
        if (this.#overflow === 'handoff' || this.#overflow === 'resuming') return;
        if (typeof this.#overflow === 'object' && this.#omp) return void this.#recoverContext(this.#omp, this.#overflow.handoffRejected);
        for (const pending of this.#switches.values()) {
          if (pending.steered || pending.started) continue;
          pending.timers.push(setTimeout(() => pending.end(new Error('The orchestrator did not wake the worker')), WAKE_GRACE_MS));
        }
        if (this.#outage?.at) return;
        if (!this.#main.meta.rateLimited) return this.#settled();
        // omp gave up on a usage limit.
        void this.#waitForReset().then(
          waiting => {
            if (!waiting) this.#settled();
          },
          error => {
            this.report(error);
            this.#settled();
          },
        );
        return;
      case 'command_output':
        if (frame.text) (this.#outputTo ?? this.#main).transcript.notice('info', frame.text);
        this.#schedule();
        return;
      case 'available_commands_update':
        this.#host.commands(this, toCommands(frame.commands));
        return;
      case 'btw_record':
        this.#btwRecord(frame.record);
        return;
      case 'subagent_lifecycle': {
        const { id, agent: role, parentToolCallId: parentCallId, status } = frame.payload;
        const agent = this.#agent(id, 'omp');
        if (status === 'started') {
          this.#update(agent, { role, parentCallId, status: 'running', activity: 'Starting' });
          void this.#pickUp(); // `wait` can start before its worker does.
        } else {
          agent.transcript.settle();
          this.#update(agent, { status: status === 'completed' || status === 'failed' ? status : 'aborted' });
        }
        return;
      }
      case 'subagent_progress': {
        const { agent: role, parentToolCallId: parentCallId, assignment, progress } = frame.payload;
        const agent = this.#agent(progress.id, 'omp');
        const pending = this.#switches.get(progress.id);
        if (pending?.steered && progress.resolvedModel && splitSelector(progress.resolvedModel).model === pending.model) pending.end();
        this.#progress(agent, { role, parentCallId, task: agent.meta.task || (assignment ?? progress.task ?? '') }, progress);
        return;
      }
      case 'subagent_event':
        this.#workerEvent(this.#agent(frame.payload.id, 'omp'), frame.payload.event);
        return;
      case 'host_tool_call':
        void this.#hostTool(frame);
        return;
      case 'host_tool_cancel':
        for (const run of this.#runs.values()) if (run.hostCallId === frame.targetId) run.controller.abort();
        return;
      case 'extension_ui_request':
        this.#uiRequest(frame);
        return;
      case 'response':
      case 'ready':
      case 'rpc_chunk':
      case 'btw_delta':
        return;
      default:
        this.#mainEvent(frame);
    }
  }

  /** Keep local pictures even when nobody opens this reply before its working copy goes away. */
  async #saveReplyImages(reply: string) {
    const paths = replyImagePaths(reply);
    if (!paths.length) return;
    const project = this.#cwd;
    const key = replyKey(reply);
    for (const path of paths) {
      if (this.#deleted) return;
      // Network shares are only read on display, never on background completion.
      if (/^[/\\]{2}/.test(path) || /^[/\\]{2}/.test(resolve(project, path))) continue;
      try {
        await readSessionImage(this.#host.folder, this.record.id, path, project, key);
      } catch {
        // An unavailable picture must not prevent saving the rest.
      }
    }
  }

  /** The run is over, with nothing left to wait for. */
  #settled() {
    // Before the status change, which already publishes. A message after the last reply leaves it without ideas.
    const last = this.#main.transcript.items.findLast(item => item.kind === 'user' || (item.kind === 'text' && item.text.trim() !== ''));
    const reply = last?.kind === 'text' ? last.text : '';
    const answered = this.#finishedReply;
    if (answered && this.status !== 'failed') finishWork(this.record, this.#main.transcript.items, reply);
    else finishWork(this.record, this.#main.transcript.items);
    this.#finishedReply = false;
    const ideas = parseSuggestions(reply);
    this.record.suggestions = ideas.length ? ideas : undefined;
    // A run without one, such as a quick follow-up, keeps the earlier summary.
    const summary = parseSummary(reply);
    if (summary) this.record.summary = summary;
    const title = parseTitle(reply);
    if (title) this.record.title = title;
    // Going idle resets the stop flag. A stopped or exhausted run did not complete.
    const { startedAt, rateLimited } = this.#main.meta;
    const completed = isActive(this.status) && !this.#reportsHalted && !this.#stopping && !rateLimited;
    this.record.updatedAt = Date.now();
    this.record.completedAt = completed && answered ? this.record.updatedAt : null;
    if (completed && answered) {
      if (reply.includes('![')) void this.#saveReplyImages(reply).catch(() => appendLog(this.#host.folder, 'Could not parse reply pictures'));
      this.#host.pet?.(this, 'main', 'complete');
    }
    if (isActive(this.status)) this.#update(this.#main, { status: 'idle' });
    const { reports } = this.record;
    const latest = reports?.at(-1);
    if (completed && reports && latest && latest.startedAt === startedAt) {
      this.#setReports(reports.with(-1, { ...latest, completedAt: this.record.updatedAt }));
    } else this.#host.changed();
    if (this.status === 'failed') this.#host.attention(this, 'The orchestrator stopped with an error');
    else if (completed && answered) this.#host.attention(this, 'The orchestrator is done', 'completion');
    this.#checkRun(); // Before omp may be closed below.
    this.#stopWhenIdle();
  }

  /**
   * The orchestrator was refused for usage: omp is about to wait `delayMs`, or has given up. omp waits only for the
   * model it is on, so when none has usage Arkride waits for the one that has it first. False when the figures do not
   * say that, and omp's own way stands.
   */
  async #waitForReset(delayMs = 0) {
    const outage: Outage = (this.#outage = {});
    const { model: current, thinking = '' } = this.#main.meta;
    const model = this.#refusedModel || current;
    if (delayMs) this.#refused.set(model, Date.now() + delayMs);
    const quota = await this.#host.quota();
    if (this.#outage !== outage) return true; // The user or omp moved on.
    const { planner, fallbackModels, disabledAccounts } = this.#nativeRouting();
    const next = model ? firstReset([{ model, thinking }, planner, ...fallbackModels], this.#refused, quota, disabledAccounts) : undefined;
    if (!next) {
      this.#outage = null;
      return false;
    }
    outage.at = next.at + RESET_MARGIN_MS;
    outage.model = next.choice.model;
    this.#main.transcript.notice('warning', `Out of usage. ${next.choice.model} has some first, at ${new Date(next.at).toLocaleString()}: the work goes on then by itself. Stop ends the wait.`);
    this.#showWait();
    this.#host.attention(this, 'Out of usage: waiting for it to reset');
    // Nothing to abort when omp has given up already.
    void this.#omp?.request({ type: 'abort_retry' }).catch(() => {}); // The exit handler reports a lost process.
    this.#timeWait(outage, next.choice);
    return true;
  }

  #showWait() {
    const { at, model } = this.#outage ?? {};
    if (at) this.#update(this.#main, { status: 'waiting', activity: `Out of usage, waiting for ${model}`, resumeAt: at });
  }

  #timeWait(outage: Outage, choice: ModelChoice) {
    const left = outage.at! - Date.now();
    if (left > 0) {
      outage.timer = setTimeout(() => this.#timeWait(outage, choice), Math.min(left, RESET_CHECK_MS));
      return;
    }
    void this.#goOn(choice).catch(error => {
      if (error === CANCELLED) return;
      this.report(error);
      this.#update(this.#main, { status: 'failed' });
      this.#endRun(error);
    });
  }

  /** The usage is back: the orchestrator takes `choice` and picks its work up again. */
  async #goOn({ model, thinking }: ModelChoice) {
    this.#dropOutage();
    this.#refused.delete(model);
    this.#refusedModel = '';
    const omp = await this.#connect();
    if (model !== this.#main.meta.model) await this.#setModel(omp, { model, thinking });
    await this.#nativePrompt(CONTINUE_PROMPT);
  }

  async #changePlanner(omp: OmpClient, planner: ModelChoice, changeModel: boolean) {
    this.#changingModel = this.#setModel(omp, planner, changeModel);
    try {
      await this.#changingModel;
    } finally {
      this.#changingModel = null;
    }
  }

  async #setModel(omp: OmpClient, { model, thinking }: ModelChoice, changeModel = true) {
    if (this.#isolatedPlanner || ISOLATED_PROVIDER.test(model)) throw new Error('An isolated provider requires a direct text prompt.');
    if (changeModel) {
      const slash = model.indexOf('/');
      await omp.request({ type: 'set_model', provider: model.slice(0, slash), modelId: model.slice(slash + 1) });
    }
    if (thinking) await omp.request({ type: 'set_thinking_level', level: thinking });
    if (this.#omp === omp) await this.#refreshState();
  }

  #dropOutage() {
    if (!this.#outage) return;
    clearTimeout(this.#outage.timer);
    this.#outage = null;
    if (this.#main.meta.resumeAt) this.#update(this.#main, { resumeAt: undefined });
  }

  #petEvent(id: string, event: AgentEvent) {
    if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end' || event.type === 'auto_compaction_end' || event.type === 'manual_compaction_end') {
      this.#host.pet?.(this, id, event);
    } else if (
      (event.type === 'message_end' && event.message.role === 'assistant' && (event.message.stopReason === 'stop' || event.message.stopReason === 'toolUse')) ||
      (event.type === 'auto_retry_end' && event.success)
    ) {
      this.#host.pet?.(this, id, 'answered');
    }
  }

  #mainEvent(event: AgentEvent) {
    const main = this.#main;
    main.transcript.apply(event);
    this.#petEvent('main', event);
    if (event.type === 'message_end') this.#finishedReply = event.message.role === 'assistant' && event.message.stopReason === 'stop';
    this.#schedule();
    this.#todoProgress(main, event);
    const activity = activityOf(event);
    if (activity) this.#update(main, { activity });
    const limited = rateLimitSignal(event);
    if (limited !== undefined) {
      if (limited !== !!main.meta.rateLimited) this.#update(main, { rateLimited: limited });
      if (!limited) {
        this.#refusedModel = '';
        this.#dropOutage(); // A request got through.
      } else if (event.type === 'message_end' && event.message.provider && event.message.model) {
        this.#refusedModel = `${event.message.provider}/${event.message.model}`;
      }
    }
    switch (event.type) {
      case 'auto_retry_start':
        if (event.delayMs! > LONG_RETRY_MS && isRateLimit(event.errorMessage)) void this.#waitForReset(event.delayMs).catch(error => this.report(error));
        break;
      case 'tool_execution_start':
        if (event.toolName !== 'wait') break;
        this.#waitCall = event.toolCallId;
        void this.#pickUp();
        break;
      case 'agent_start':
        if (this.#overflow === 'resuming' || this.#overflow === 'handoff') this.#overflow = 'attempted';
        else if (typeof this.#overflow === 'object') this.#overflow = undefined;
        if (!this.record.pendingWork) {
          this.record.pendingWork = [];
          this.#host.changed();
        }
        this.#waitCall = null;
        clearTimeout(this.#idleTimer);
        this.#dropOutage();
        this.#update(main, { status: 'running', activity: 'Thinking', rateLimited: false });
        break;
      case 'agent_end':
        if (event.awaitingAsyncWork) this.#update(main, { status: 'waiting', activity: 'Waiting for workers' });
        break;
      case 'turn_end':
        void this.#refreshStats().catch(() => {}); // The exit handler reports a lost process.
        this.#refreshGit();
        break;
      case 'auto_compaction_end':
      case 'manual_compaction_end':
        if (!event.aborted && !event.skipped) void this.#refreshStats().catch(() => {});
        break;
      // A fallback to another provider's model; the pane says which one serves now.
      case 'retry_fallback_applied':
      case 'model_changed':
        void this.#refreshState().catch(() => {});
        break;
      case 'tool_execution_end':
        if (event.toolCallId === this.#waitCall) this.#waitCall = null;
        break;
      case 'queue_update':
        this.#setState({
          queued: [...event.steering.map(text => ({ text, queue: 'steering' as const })), ...event.followUp.map(text => ({ text, queue: 'followUp' as const }))],
        });
        void this.#pickUp();
        break;
    }
  }

  /**
   * While the orchestrator only waits for workers, it takes the oldest queued message and plans it: steering one ends
   * the `wait` and leaves the workers running. One per `wait`; a command stays queued, and so does what is behind it.
   */
  async #pickUp() {
    const next = this.#state.queued.find(message => message.queue === 'followUp');
    if (!this.#waitCall || !next || next.text.startsWith('/')) return;
    if (![...this.#agents.values()].some(({ meta }) => meta.kind === 'omp' && isActive(meta.status))) return;
    this.#waitCall = null; // Before the first await, so the next frame cannot take a second one.
    let images: ImageAttachment[] = [];
    try {
      const taken = await this.unqueue(null, next);
      if (!taken.removed) return; // Delivered or taken back meanwhile.
      images = taken.images;
      this.#writeRoster();
      await this.#omp!.request({
        type: 'prompt',
        message: next.text,
        images: images.length ? images.map(image => ({ type: 'image', ...image })) : undefined,
        streamingBehavior: 'steer',
      });
    } catch (error) {
      this.#main.transcript.notice('error', `Not sent (${(error as Error).message}): ${this.#withImages(next.text, images)}`);
      this.#schedule();
    }
  }

  #uiRequest(frame: UiFrame) {
    if (typeof frame.id === 'string' && frame.id.startsWith(REVIEW_PREFIX)) return;
    if (frame.targetId && this.#reviews.has(frame.targetId)) return;
    delete frame.isolatedChange;
    switch (frame.method) {
      case 'select':
      case 'confirm':
      case 'input':
      case 'editor':
      case 'form':
        this.#setState({ requests: [...this.#state.requests, frame as UiRequest] });
        this.#host.attention(this, frame.title || 'The orchestrator needs an answer');
        break;
      case 'cancel':
        this.#setState({ requests: this.#state.requests.filter(request => request.id !== frame.targetId) });
        break;
      case 'notify':
        if (frame.message) this.#main.transcript.notice('info', frame.message);
        this.#schedule();
        break;
    }
  }

  // ---- omp workers

  /** Lists the workers the orchestrator could reuse, last finished first, with how full their context is. */
  #writeRoster() {
    if (!this.#rosterFile) return;
    const idle = [...this.#agents.values()]
      .filter(
        ({ meta, contextTokens, compacted }) =>
          meta.kind === 'omp' && !meta.id.includes('.') && (meta.status === 'completed' || meta.status === 'failed') && contextTokens && !compacted && !this.#state.removed.includes(meta.id),
      )
      .sort((a, b) => b.meta.endedAt! - a.meta.endedAt!)
      .slice(0, MAX_LISTED)
      .map(({ meta: { id, role, endedAt }, contextTokens }) => ({ id, role, contextTokens, endedAt }));
    try {
      writeFileSync(this.#rosterFile, JSON.stringify(idle));
    } catch {
      // Only a hint for the orchestrator: not worth failing the user's prompt over.
    }
  }

  #progress(agent: Agent, identity: Partial<AgentMeta>, progress: WorkerProgress) {
    const { tokens = 0, cost = 0, contextTokens, contextWindow, resolvedModel } = progress;
    agent.contextTokens = contextTokens;
    if (agent.compacted?.answered && contextTokens !== agent.compacted.tokens) delete agent.compacted;
    this.#update(agent, {
      ...identity,
      tokens,
      cost,
      ...(resolvedModel && splitSelector(resolvedModel)),
      contextWindow: contextWindow ?? agent.meta.contextWindow,
      contextPercent: !agent.compacted && contextTokens && contextWindow ? (contextTokens / contextWindow) * 100 : undefined,
    });
  }

  #workerEvent(agent: Agent, event: AgentEvent) {
    agent.transcript.apply(event);
    this.#petEvent(agent.meta.id, event);
    this.#schedule();
    this.#todoProgress(agent, event);
    const activity = activityOf(event);
    if (activity && isActive(agent.meta.status)) {
      const percent = intentPercent(event);
      this.#update(agent, { activity, ...(percent !== undefined && { progressPercent: percent }) });
    }
    // A finished worker that is messaged again runs again; its own events may be the first sign of it.
    if (event.type === 'agent_start' && !isActive(agent.meta.status)) this.#update(agent, { status: 'running', activity: 'Thinking' });
    const limited = rateLimitSignal(event);
    if (limited !== undefined && limited !== !!agent.meta.rateLimited) this.#update(agent, { rateLimited: limited });
    if (event.type === 'retry_fallback_applied') this.#update(agent, splitSelector(event.to));
    // omp reports no figure for the smaller context until the worker's next reply.
    if ((event.type === 'auto_compaction_end' || event.type === 'manual_compaction_end') && !event.aborted && !event.skipped) {
      agent.compacted = { tokens: agent.contextTokens, answered: false };
      this.#update(agent, { contextPercent: undefined });
    } else if (agent.compacted && event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason !== 'aborted' && event.message.stopReason !== 'error') {
      agent.compacted.answered = true;
    }
    const pending = this.#switches.get(agent.meta.id);
    const reply = pending?.steered ? switchReply(event, pending.model) : undefined;
    if (reply === true) {
      pending!.end();
    } else if (reply) pending!.end(new Error(reply));
  }

  /**
   * Moves a rate-limited omp worker, and no other, to another of the workers' models. A running one takes it at its
   * next request. One that stopped is first woken through the orchestrator, which keeps its task and history.
   * Resolves once omp confirms the model.
   */
  async switchWorkerModel(workerId: string, model: string, models: ModelInfo[], quota: Quota): Promise<void> {
    await this.#load();
    const agent = this.#agents.get(workerId);
    if (agent?.meta.kind !== 'omp') throw new Error('Only an omp worker can switch models');
    if (this.#state.removed.includes(workerId)) throw new Error('The worker was removed');
    if (this.#switches.has(workerId)) throw new Error('A model switch is already under way');
    if (this.record.workersOff && !isActive(agent.meta.status)) throw new Error('Workers are off in this session. Turn them on to switch this worker.');
    if (!agent.meta.rateLimited || agent.meta.status === 'aborted') throw new Error('The worker is not rate limited');
    if (this.#isolatedOnly || ISOLATED_PROVIDER.test(model)) throw new Error('Isolated workers are one-shot.');
    const { workers, disabledAccounts } = this.#nativeRouting();
    const choice = workerChoices(workers, agent.meta.model, models, quota, disabledAccounts).find(choice => choice.model === model);
    // Whitespace would end `/switch`'s argument.
    if (!choice || /\s/.test(selector(choice))) throw new Error(`${model} cannot take over this worker`);

    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const pending: ModelSwitch = {
      model,
      selector: selector(choice),
      steered: false,
      token: '',
      applied: false,
      started: false,
      timers: [],
      end: error => {
        if (this.#switches.get(workerId) !== pending) return;
        this.#switches.delete(workerId);
        pending.timers.forEach(clearTimeout); // Clears the poll interval too.
        if (this.#requests.delete(workerId)) this.#writeRequests();
        if (error) reject(error);
        else {
          // The limit was the old model's. A retry still waiting out its delay will use this one.
          this.#update(agent, { ...splitSelector(pending.selector), rateLimited: false });
          resolve();
        }
        if (this.hasWork) return;
        this.#checkRun(); // A switch that failed may have been all that was left.
        this.#stopWhenIdle();
      },
    };
    pending.timers.push(setTimeout(() => pending.end(new Error('omp did not confirm the model switch')), SWITCH_TIMEOUT_MS));
    this.#switches.set(workerId, pending);
    if (this.#omp && isActive(agent.meta.status)) {
      pending.steered = true;
      // omp runs the command on the worker's own session. That it accepted the message says nothing about the model.
      this.#omp.request({ type: 'steer_subagent', subagentId: workerId, message: `/switch ${pending.selector}` }).catch(error => {
        if (pending.steered) pending.end(error); // Not one that stopped first: it is being woken instead.
      });
    } else this.#wake(workerId, pending);
    return promise;
  }

  /** Has the extension set a stopped worker's model, then wakes it through the orchestrator. */
  #wake(workerId: string, pending: ModelSwitch) {
    pending.steered = false;
    pending.token = randomUUID();
    const run = async () => {
      if (this.#switches.get(workerId) !== pending) return; // Stopped meanwhile: no omp is started for it.
      await this.#connect();
      if (this.#switches.get(workerId) !== pending) return;
      const { model, thinking = '' } = splitSelector(pending.selector);
      this.#requests.set(workerId, { token: pending.token, model, thinking });
      this.#writeRequests();
      pending.timers.push(setInterval(() => this.#checkApplied(workerId, pending), APPLY_POLL_MS));
      // Before the wake, so that an idle worker's first request already goes to the new model.
      for (let waited = 0; waited < IDLE_APPLY_MS && !pending.applied && this.#switches.get(workerId) === pending; waited += APPLY_POLL_MS) {
        await sleep(APPLY_POLL_MS);
      }
      if (this.#switches.get(workerId) !== pending) return;
      await this.#nativePrompt(relayPrompt(workerId, CONTINUE_PROMPT));
      if (!pending.started && this.status === 'failed') pending.end(new Error('The orchestrator could not wake the worker'));
    };
    // Deferred: a caller may be in the middle of updating this worker.
    queueMicrotask(() => void run().catch(error => pending.end(error)));
  }

  #writeRequests() {
    writeFileSync(this.#requestFile, JSON.stringify(Object.fromEntries(this.#requests)));
  }

  /** The switch of a woken worker is done once the extension has set the model and the worker runs. */
  #checkApplied(workerId: string, pending: ModelSwitch) {
    if (this.#switches.get(workerId) !== pending) return;
    if (!pending.applied && this.#requests.has(workerId)) {
      const file = `${this.#requestFile}.${pending.token}`;
      let answer: { error?: string };
      try {
        answer = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return; // Not answered yet.
      }
      rmSync(file, { force: true });
      if (answer.error) return pending.end(new Error(answer.error));
      pending.applied = true;
    }
    if (pending.applied && pending.started) pending.end();
  }

  async messageWorker(id: string, text: string, images: ImageAttachment[] = [], queue = false) {
    const agent = this.#agents.get(id);
    if (isolatedCommand.test(text.trimStart())) throw new Error('Send /isolated directly from the main composer.');
    if (agent?.meta.kind === 'isolated' || (!agent && id.startsWith('Isolated-'))) throw new Error('Isolated workers are one-shot. Send a new /isolated task in the main composer.');
    if (this.#isolatedPlanner || this.#isolatedOnly) throw new Error('This isolated role does not support messaging other workers.');
    if (ISOLATED_SWITCH.test(text)) throw new Error('Select an isolated provider in the model picker.');
    if (agent?.meta.kind === 'webui') {
      const assistant = this.record.assistants.find(entry => entry.id === id)!;
      void this.#ask(assistant, text, undefined, images).catch(() => {}); // `#ask` shows the failure in the transcript.
      return;
    }
    // A worker takes `/mcp` as plain text.
    if (agent && MCP_COMMAND.test(text)) return this.#mcp(text, agent);
    if (this.#omp && agent && isActive(agent.meta.status)) {
      if (queue) {
        agent.held.push({ text, images });
        this.#showHeld(agent);
      } else {
        await this.#omp.request({ type: 'steer_subagent', subagentId: id, message: this.#withImages(text, images) });
      }
    } else {
      if (this.record.workersOff) throw new Error('Workers are off in this session. Turn them on to message this worker.');
      await this.#nativePrompt(relayPrompt(id, this.#withImages(text, images)));
    }
  }

  #showHeld(agent: Agent) {
    this.#update(agent, { queued: agent.held.map(message => message.text) });
  }

  /** The oldest held message, to a worker that just finished; the rest wait for its next finish. */
  async #sendHeld(agent: Agent) {
    if (this.#stopping) return;
    const next = agent.held.shift();
    if (!next) return;
    this.#showHeld(agent);
    await this.#nativePrompt(relayPrompt(agent.meta.id, this.#withImages(next.text, next.images)));
  }

  #dropHeld(agent: Agent) {
    if (!agent.held.length) return;
    for (const { text } of agent.held) agent.transcript.notice('warning', `Not sent, the worker was stopped: ${text}`);
    agent.held = [];
    this.#showHeld(agent);
  }

  /** `steer_subagent` takes text only, so a worker gets its pictures as files to read, one line each after the text. */
  #withImages(text: string, images: ImageAttachment[]) {
    if (!images.length) return text;
    const folder = join(this.#host.folder, 'sessions', this.record.id, 'images');
    mkdirSync(folder, { recursive: true });
    const lines = images.map(({ mimeType, data }) => {
      const path = join(folder, `${randomUUID()}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice('image/'.length)}`);
      writeFileSync(path, data, 'base64');
      return `Attached image, open it with \`read\`: ${path}`;
    });
    return `${text}\n\n${lines.join('\n')}`;
  }

  async stopWorker(id: string) {
    this.takeOver();
    this.#forgetRateLimit(id);
    const run = this.#runs.get(id);
    if (run) run.controller.abort();
    else await this.#omp?.request({ type: 'cancel_subagent', subagentId: id });
  }

  /** Hides a worker and its descendants, stopping them first. */
  async removeWorker(id: string) {
    await this.#load();
    const ids = [...this.#agents.keys()].filter(key => key === id || key.startsWith(`${id}.`));
    const active = (key: string) => {
      const agent = this.#agents.get(key);
      return agent !== undefined && isActive(agent.meta.status);
    };
    // Stopping a worker stops what it started; only those left behind by an ended parent need their own stop.
    const toStop = ids.filter(key => active(key) && (key === id || !active(key.slice(0, key.lastIndexOf('.')))));
    await Promise.all(toStop.map(key => this.stopWorker(key)));
    for (const key of ids) {
      this.#forgetRateLimit(key);
      this.#dropHeld(this.#agents.get(key)!);
    }
    this.#setRemoved([...new Set([...this.#state.removed, ...ids])]);
    this.#host.changed();
  }

  /** The user stopped the worker: it is no longer waiting for another model. */
  #forgetRateLimit(id: string) {
    this.#switches.get(id)?.end(new Error('The worker was stopped'));
    const agent = this.#agents.get(id);
    if (!agent?.meta.rateLimited) return;
    this.#update(agent, { rateLimited: false });
    // A worker that stopped on the limit still has its messages; nothing is left to deliver them.
    if (!isActive(agent.meta.status)) this.#dropHeld(agent);
  }

  // ---- Open WebUI workers

  #assistantAgent(assistant: AssistantRecord) {
    const agent = this.#agent(assistant.id, 'webui');
    this.#update(agent, {
      role: ASSISTANT_TOOL.label,
      task: assistant.task,
      model: this.#host.settings.webui.model,
      parentCallId: assistant.parentCallId,
      startedAt: assistant.startedAt,
      url: assistant.chat && this.#host.webui?.chatUrl(assistant.chat.chatId),
    });
    return agent;
  }

  /** Answers a host tool call with what `work` gives, or with its error. */
  async #answer(id: string, work: (signal: AbortSignal) => Promise<BrowserToolContent[]>) {
    const controller = new AbortController();
    this.#runs.set(id, { controller, hostCallId: id });
    let content: BrowserToolContent[];
    let isError = false;
    try {
      content = await work(controller.signal);
    } catch (error) {
      isError = true;
      content = [{ type: 'text', text: (error as Error).message }];
    } finally {
      this.#runs.delete(id);
    }
    // Stopping the session has already closed omp's input.
    if (!this.#stopping) this.#omp?.send({ type: 'host_tool_result', id, result: { content }, isError });
  }

  async #hostTool(call: HostToolCall) {
    const { id, arguments: args } = call;
    if (this.#sandbox && call.toolName === SANDBOX_TOOL.name) {
      return this.#answer(id, async signal => [{ type: 'text', text: await sandboxCommand(args.command, signal) }]);
    }
    if (this.#sandbox && call.toolName !== BROWSER_TOOL.name) {
      return this.#answer(id, async () => {
        throw new Error('This host tool is disabled by the network sandbox.');
      });
    }
    if (call.toolName === BROWSER_TOOL.name) {
      return this.#answer(id, signal => {
        if (!BROWSER_TOOL.parameters.properties.action.enum.includes(args.action as BrowserAction)) throw new Error(`Unknown browser action ${String(args.action)}`);
        if (!this.#host.browserTool) throw new Error('Browser tab control requires Arkride desktop.');
        return this.#host.browserTool(args as unknown as BrowserToolArgs, signal);
      });
    }
    if (call.toolName === ISOLATED_TOOL.name) {
      const omp = this.#omp;
      let isError = true;
      let text = 'Give the isolated worker a task.';
      if (typeof args?.task === 'string' && containsSecret(args.task)) {
        text = 'Task blocked. Remove secrets and send only a self-contained, project-safe task.';
      } else if (typeof args?.task === 'string' && args.task.trim()) {
        try {
          await this.#startIsolated(args.task, call);
          text = 'Isolated worker completed. Only the user can see its answer in Workers.';
          isError = false;
        } catch (error) {
          text = error instanceof IsolatedDispatchFailure || error instanceof IsolatedFailure ? error.message : 'Isolated worker did not complete.';
        }
      }
      if (isError && !this.#stopping && !this.#isolatedNotices.has(text)) {
        this.#isolatedNotices.add(text);
        this.#notice('error', text);
      }
      if (!this.#stopping && omp === this.#omp) omp?.send({ type: 'host_tool_result', id, result: { content: [{ type: 'text', text }] }, isError });
      return;
    }
    if (call.toolName === MERGE_TOOL.name) {
      return this.#answer(id, async () => [{ type: 'text', text: await this.#host.mergeTool(this, args as unknown as MergeToolArgs) }]);
    }
    const task = String(call.arguments.task ?? '');
    const { assistants } = this.record;
    let assistant = assistants.find(entry => entry.id === call.arguments.continue);
    if (!assistant) {
      assistant = { id: `WebUI-${assistants.length + 1}`, task, parentCallId: call.toolCallId, startedAt: Date.now(), private: true };
      assistants.push(assistant);
      this.#host.changed();
    }
    // Open WebUI is untrusted and the orchestrator has tools: it gets these fixed words, never the server's.
    let text = `${assistant.id} answered. Only the user can see the answer, in its worker pane.`;
    let isError = false;
    try {
      if (this.#runs.has(assistant.id)) throw new Error('Still answering');
      await this.#ask(assistant, task, call.id);
    } catch {
      isError = true; // The pane says why.
      text = `${assistant.id} did not answer. The user can see why in its worker pane.`;
    }
    this.#omp?.send({ type: 'host_tool_result', id: call.id, result: { content: [{ type: 'text', text }] }, isError });
  }

  /** Sends a message to the assistant's chat and waits for the reply to finish; the reply is shown in its pane only. */
  async #ask(assistant: AssistantRecord, text: string, hostCallId?: string, images?: ImageAttachment[]): Promise<void> {
    const { webui } = this.#host;
    assistant.startedAt = Date.now();
    assistant.endedAt = undefined;
    const agent = this.#assistantAgent(assistant);
    const controller = new AbortController();
    this.#runs.set(assistant.id, { controller, hostCallId });
    this.#update(agent, { status: 'running', activity: 'Thinking' });
    try {
      if (!webui) throw new Error('Open WebUI is not set up in Settings');
      assistant.chat = await webui.send(text, assistant.chat ?? null, controller.signal, images);
      this.#host.changed();
      this.#update(agent, { url: webui.chatUrl(assistant.chat.chatId) });
    } catch (error) {
      this.#runs.delete(assistant.id);
      agent.transcript.notice('error', (error as Error).message);
      this.#update(agent, { status: controller.signal.aborted ? 'aborted' : 'failed' });
      this.#checkRun();
      throw error;
    }
    return this.#follow(assistant, controller);
  }

  /** Polls the assistant's chat until the reply is finished. */
  async #follow(assistant: AssistantRecord, controller = new AbortController()): Promise<void> {
    const { webui } = this.#host;
    const agent = this.#agent(assistant.id, 'webui');
    const { chatId } = assistant.chat!;
    if (!this.#runs.has(assistant.id)) this.#runs.set(assistant.id, { controller });
    let failures = 0;
    try {
      if (!webui) throw new Error('Set up Open WebUI in Settings to load this chat');
      while (true) {
        const view = await webui.read(chatId, controller.signal).catch(error => {
          if (controller.signal.aborted || ++failures === 5) throw error;
          return null;
        });
        if (view) {
          failures = 0;
          agent.transcript.replace(view.items);
          const last = view.items.at(-1);
          const activity = last?.kind === 'tool' ? last.name : last?.kind === 'text' ? 'Writing' : 'Thinking';
          if (view.pending && agent.meta.status !== 'waiting') this.#host.attention(this, `${assistant.id} wants to run a tool`);
          if (view.pending) this.#update(agent, { status: 'waiting', activity: 'Needs approval', tokens: view.tokens });
          else if (view.running) this.#update(agent, { status: 'running', activity, tokens: view.tokens, startedAt: assistant.startedAt });
          else {
            assistant.endedAt ??= Date.now();
            this.#update(agent, { status: view.error ? 'failed' : 'completed', tokens: view.tokens, endedAt: assistant.endedAt });
            if (view.error) throw new Error(view.error);
            return;
          }
        }
        await sleep(POLL_MS, undefined, { signal: controller.signal });
      }
    } catch (error) {
      if (controller.signal.aborted) {
        await webui?.cancel(chatId).catch(() => {}); // Best effort: the reply may already be over.
        this.#update(agent, { status: 'aborted' });
        throw new Error('Stopped by the user');
      }
      agent.transcript.notice('error', (error as Error).message);
      this.#update(agent, { status: 'failed' });
      throw error;
    } finally {
      this.#runs.delete(assistant.id);
      // No `session_settled` follows the end of a pane's own answer.
      this.#checkRun();
    }
  }

  async decide(workerId: string, callId: string, approve: boolean) {
    const chat = this.record.assistants.find(entry => entry.id === workerId)?.chat;
    if (chat) await this.#host.webui?.resolve(chat, callId, approve);
  }
}
