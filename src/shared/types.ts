import type { IsolatedProvider } from './isolated.ts';

export type Status = 'idle' | 'running' | 'waiting' | 'completed' | 'failed' | 'aborted';

/** `pending` is a tool call held for the user's approval. */
export type ToolStatus = 'running' | 'done' | 'error' | 'pending';

export type Item =
  | { kind: 'user'; text: string; from: 'you' | 'orchestrator'; images?: string[] }
  /** `usage`: only on the last text of an answer that ends a turn. */
  | { kind: 'text'; text: string; live?: boolean; usage?: { ms: number; tokens: number; cost: number } }
  | { kind: 'thinking'; text: string; live?: boolean; ms?: number }
  | {
      kind: 'tool';
      callId: string;
      name: string;
      args: unknown;
      status: ToolStatus;
      output: string;
      /** omp's own diff text. */
      diff?: string;
      ms?: number;
      exitCode?: number;
      found?: { matches: number; files: number };
      steps?: ShellStep[];
      /** omp's short purpose of the call, the card's title. */
      intent?: string;
      timeoutMs?: number;
      /** The call did nothing. */
      idle?: boolean;
      /** `read`: line number of the first output line. */
      firstLine?: number;
      todos?: TodoPhase[];
    }
  /** `markdown`: Arkride wrote `text` as markdown; other notices are shown as they are. */
  | { kind: 'notice'; level: 'info' | 'warning' | 'error'; text: string; markdown?: true; sender?: string }
  /** omp injected a rule (TTSR) into the agent's context. */
  | { kind: 'rule'; name: string; text: string }
  /** A skill the user invoked with `/skill:name`; `prompt` is what was typed. */
  | { kind: 'skill'; name: string; prompt?: string };

/** One simple command of a bash script as omp ran it; `from`/`to` index `args.command` (UTF-16). */
export interface ShellStep {
  from: number;
  to: number;
  state: 'pending' | 'running' | 'ok' | 'fail' | 'skipped';
  ms?: number;
  exit?: number;
  runs?: number;
}

export interface AgentMeta {
  /** `main` for the orchestrator, else the worker's id, unique within the session. */
  id: string;
  kind: 'main' | 'omp' | 'webui' | 'isolated';
  role: string;
  task: string;
  model: string;
  thinking?: string;
  status: Status;
  activity: string;
  /** The provider refused this omp agent's model for now. */
  rateLimited?: boolean;
  /** The orchestrator is out of usage and goes on by itself at this time. */
  resumeAt?: number;
  startedAt?: number;
  endedAt?: number;
  tokens: number;
  cost: number;
  contextPercent?: number;
  contextWindow?: number;
  /** Estimated share of this run's work that is done, 0 to 100; absent while unknown. It drops when work is found. */
  progressPercent?: number;
  /** Messages Arkride holds until this running worker finishes, oldest first. */
  queued?: string[];
  /** Orchestrator tool call that spawned this worker. */
  parentCallId?: string;
  /** Open WebUI page of this worker's chat. */
  url?: string;
}

export interface TodoPhase {
  name: string;
  tasks: { content: string; status: 'pending' | 'in_progress' | 'completed' | 'abandoned' }[];
}

export interface UiRequest {
  id: string;
  method: 'select' | 'confirm' | 'input' | 'editor' | 'form';
  title?: string;
  message?: string;
  options?: string[];
  optionDetails?: { description?: string }[];
  placeholder?: string;
  prefill?: string;
  secret?: boolean;
  approval?: boolean;
  /** Desktop-only review. A null before means a new file. */
  isolatedChange?: { path: string; before: string | null; after: string };
  html?: string;
}

export type UiAnswer = { value: string } | { confirmed: boolean } | { cancelled: true } | { data: Record<string, string | number | boolean | string[]> };

/** `yolo` skips every question, tool approvals and the `ask` tool alike. */
export type Approval = 'yolo' | 'write' | 'always-ask';

export interface ModelChoice {
  /** `provider/id`; empty means omp's own configuration decides. */
  model: string;
  /** Thinking level; empty means the model's default. */
  thinking: string;
}

/** The session's own accounts and fallbacks, shared by the planner and workers. */
export interface SessionRouting {
  preferredAccounts: Record<string, AccountIdentity>;
  disabledAccounts: Record<string, string[]>;
  fallbackModels: ModelChoice[];
}

export interface Assignment {
  planner: ModelChoice;
  /** Models the workers may run on. None leaves it to omp; with several the orchestrator picks one per task. */
  workers: ModelChoice[];
  routing?: SessionRouting;
  approval: Approval;
  /** The orchestrator does all the work itself; `workers` is kept for when they are turned on again. */
  workersOff?: boolean;
  /** The session works in its own copy of the project; fixed once it is created. In the defaults: what a new session starts from, set in Settings. */
  isolated?: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
}

export interface OpenItem {
  id: string;
  /** Changes whenever the work to acknowledge changes. */
  version: string;
  /** Only an explicit user choice defers this version past finalization. */
  deferred?: true;
  kind: 'unfinished' | 'blocked' | 'unverified';
  text: string;
  /** Transcript item key, when the originating message is available. */
  source?: string;
}

export interface SessionInfo extends Assignment {
  id: string;
  projectId: string;
  title: string;
  updatedAt: number;
  completedAt?: number;
  status: Status;
  needsInput: boolean;
  /** Any of its agents is at work, or a question waits for the user: it cannot be finalized now. */
  running: boolean;
  /** An isolated session's copy exists now: there is something to finalize. */
  hasCopy: boolean;
  /** That copy holds changes the project has not got. */
  hasChanges: boolean;
  /** Its changes were merged into the project, and it has had no new copy since. */
  finalized?: boolean;
  finalizing: boolean;
  /** The short file-write lock, not the whole time an agent is resolving conflicts. */
  mergingFiles: boolean;
  /** Selected for project-wide finalization, including sessions still awaiting their turn. */
  inBatch: boolean;
  /** For a merge session not finalized yet: the sessions it was given. */
  mergeSources?: string[];
  /** The merge session that finalized this one, until new work starts in it. */
  mergedInto?: string;
  /** The session's advisor is on. */
  advisor?: boolean;
  /** Next steps the orchestrator's last reply proposed, offered as buttons. */
  suggestions?: string[];
  /** What the session last reported as done. */
  summary?: string;
  openItems?: OpenItem[];
}

export interface WorkspaceFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** Lines; null for a binary file. */
  added: number | null;
  removed: number | null;
}

/** What finalizing all of a project's sessions came to. */
export interface ProjectFinalized {
  finalized: number;
  failed: { title: string; reason: string }[];
}

/** What an isolated session changed, against the project as it is now. */
export interface WorkspaceReview {
  /** Names the reviewed state: applying fails when the copy has changed since. */
  revision: string;
  files: WorkspaceFile[];
  /** The project folder changed since the copy was last brought up to date. */
  behind: boolean;
  /** Files changed on both sides that git cannot merge by itself. */
  conflicts: string[];
  /** Files still holding conflict markers from an update. */
  unresolved: string[];
  /** Other isolated sessions of the project that changed some of the same files. */
  overlaps: { sessionId: string; title: string; files: string[] }[];
}

export type AdvisorScope = 'project' | 'user';

/** One advisor of a WATCHDOG.yml, as the form shows it. */
export interface AdvisorEntry {
  /** Name in the file when it was read; absent for a new one. Keeps the fields Arkride does not show when renamed. */
  was?: string;
  name: string;
  enabled: boolean;
  /** `provider/id[:level]`; '' leaves it to omp's advisor role. */
  model: string;
  /** null leaves omp's default (read, grep, glob, recall); [] grants none. */
  tools: string[] | null;
  reviewMode: 'turn' | 'agent-end';
  reviewInterval: number;
  /** '' inherits omp's setting. */
  syncBacklog: '' | 'off' | '1' | '3' | '5' | 'strict';
  scope: 'all' | 'main' | 'subagent';
  includeReasoning: boolean;
  /** null inherits. */
  maxNotesPerUpdate: number | null;
  instructions: string;
}

export interface AdvisorFile {
  scope: AdvisorScope;
  path: string;
  exists: boolean;
  instructions: string;
  advisors: AdvisorEntry[];
  /** Skipped entries; or why the file cannot be read, and then `readable` is false and it cannot be saved. */
  problems: string[];
  readable: boolean;
}

/** The built-in tools an advisor can be granted, checked against omp 19.8. */
export const ADVISOR_TOOLS: string[] = [
  'read',
  'grep',
  'glob',
  'find',
  'recall',
  'bash',
  'edit',
  'write',
  'eval',
  'lsp',
  'web_search',
  'ast_grep',
  'ast_edit',
  'debug',
  'task',
  'wait',
  'todo',
  'ask',
  'github',
  'gitlab',
  'security_scan',
  'checkpoint',
  'rewind',
  'context_notes',
  'new_context',
  'retain',
  'reflect',
  'memory_edit',
  'learn',
  'manage_skill',
];

export interface SessionState {
  todos: TodoPhase[];
  requests: UiRequest[];
  /** Steering first. */
  queued: QueuedMessage[];
  /** Workers the user removed: their cost still counts, but they are shown nowhere. */
  removed: string[];
  git: GitInfo | null;
}

export interface QueuedMessage {
  text: string;
  queue: 'steering' | 'followUp';
}

export interface GitInfo {
  branch: string;
  staged: number;
  dirty: number;
  untracked: number;
  /** Name of the repository's root folder. */
  name?: string;
  /** Tracked and unignored files of the whole repository. */
  fileCount?: number;
}

/** A picture attached to a message; `data` is base64. */
export interface ImageAttachment {
  mimeType: string;
  data: string;
}

export interface CommandInfo {
  /** Without the slash. */
  name: string;
  aliases?: string[];
  description?: string;
  /** 'builtin' | 'skill' | 'extension' | 'custom' | 'file' | ... */
  source: string;
  input?: { hint?: string };
  subcommands?: { name: string; description?: string }[];
  /** A running worker can execute it; for others only the orchestrator can. */
  worker: boolean;
}

/** What the orchestrator said it had got done, asked while a prompt ran. */
export interface ProgressReport {
  /** When that run began: the orchestrator's `startedAt`. */
  startedAt: number;
  /** Epoch milliseconds. */
  at: number;
  text: string;
  /** The estimate when it was given, 0 to 100. */
  percent?: number;
  /** Only on the last report of a prompt that finished successfully. */
  completedAt?: number;
}

export interface AgentSnapshot {
  meta: AgentMeta;
  items: Item[];
  /** The orchestrator's only, oldest first. */
  reports?: ProgressReport[];
}

export interface SessionSnapshot extends SessionState {
  id: string;
  agents: AgentSnapshot[];
}

export interface AgentPatch {
  meta?: AgentMeta;
  /** Total item count after the patch. */
  length: number;
  items: [index: number, item: Item][];
  /** All of them, sent when they changed. */
  reports?: ProgressReport[];
}

export interface WebuiSettings {
  url: string;
  model: string;
  toolIds: string[];
  knowledgeIds: string[];
  webSearch: boolean;
  /** `ask` holds each tool call for approval in Arkride; `full` runs them. */
  approval: 'ask' | 'full';
}

/** How many workers to have at work at once: 1 to `MAX_WORKERS`, or `auto`. */
export type WorkerLimit = number | 'auto';

export interface Settings {
  ompPath: string;
  /** The workers to have at work at once when the work splits, and never more; `auto` leaves 1 to `AUTO_WORKERS` to the orchestrator. */
  maxWorkers: WorkerLimit;
  defaults: Assignment;
  /** What a merge session's orchestrator runs on; unset or with no model, the one new sessions start with. */
  mergeModel?: ModelChoice;
  webui: WebuiSettings;
  /** By provider, the account omp should use first; none leaves the order to omp. */
  preferredAccounts?: Record<string, AccountIdentity>;
  /** By provider, the omp identity keys of accounts Arkride must not use. */
  disabledAccounts?: Record<string, string[]>;
  /** At most one model per provider, in order of preference, to go on with when another provider's accounts run out. */
  fallbackModels?: ModelChoice[];
  /** Tokens a worker's task uses between two requests to wrap up or report back; 0 turns them off. */
  workerTokenCheck: number;
  /** Minutes between the orchestrator's progress reports on a running prompt, up to 1440; 0 turns them off. */
  progressReportMinutes: number;
  /** Whether progress bars are drawn; on unless turned off. The figures are kept either way. */
  showProgressBars: boolean;
  /** Whether the system's notifications are shown; on unless turned off. */
  desktopNotifications: boolean;
  /** Whether Orbit, the iPhone remote, may use the sessions; off unless turned on. */
  orbit?: boolean;
  /** Whether the companion floats on the desktop; off unless turned on. */
  companion?: boolean;
}

/** What tells a signed-in account apart across quota reads. */
export interface AccountIdentity {
  email?: string;
  accountId?: string;
  projectId?: string;
  orgId?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  thinking: string[];
  /** Release date (or last update if undated), to the precision the catalog provides. */
  date?: string;
  /** omp's base USD rates per million tokens. */
  cost?: { input: number; output: number };
}

export interface WebuiCatalog {
  /** `toolIds` and `knowledge` (names) are what the model has attached in Open WebUI. */
  models: { id: string; name: string; toolIds: string[]; knowledge: string[] }[];
  tools: { id: string; name: string; description: string }[];
  knowledge: { id: string; name: string }[];
}

export interface AppSnapshot {
  /** Only available to the trusted desktop settings and model picker. */
  isolatedProviders?: IsolatedProvider[];
  /** Read-only desktop status; never a source of local project or session ids. */
  peer?: {
    name: string;
    projects: {
      name: string;
      sessions: { title: string; updatedAt: number; running: boolean; needsInput: boolean; progress?: number }[];
    }[];
  };
  projects: Project[];
  sessions: SessionInfo[];
  /** The projects whose sessions are being finalized together. */
  finalizingProjects: string[];
  settings: Settings;
  hasWebuiKey: boolean;
  /** A key is saved and cannot be decrypted here; it has to be entered again. */
  webuiKeyUnreadable: boolean;
}

/** One limit window of a signed-in account, such as Claude's 5 hours. */
export interface QuotaWindow {
  id: string;
  label: string;
  /** 0 to 1. */
  left: number;
  resetsAt?: number;
  /** Every model of the account draws on it. */
  shared?: boolean;
}

export interface QuotaAccount {
  id: string;
  provider: string;
  plan?: string;
  email?: string;
  /** Absent when nothing tells this account apart, so it cannot be preferred. */
  identity?: AccountIdentity;
  /** omp's identity key; absent when this account cannot be turned off. */
  key?: string;
  windows: QuotaWindow[];
  /** Epoch ms of the provider's figures. */
  fetchedAt: number;
}

export interface Quota {
  accounts: QuotaAccount[];
  /** Why the last refresh failed; `accounts` are then the last good ones. */
  error?: string;
}

export type McpScope = 'user' | 'project';
export type McpTransport = 'stdio' | 'http' | 'sse';

export interface ToolUpdate {
  id: string;
  kind: 'mcp' | 'omp' | 'plugin';
  name: string;
  scope?: McpScope;
  current?: string;
  latest?: string;
  status: 'available' | 'current' | 'manual' | 'error' | 'updated';
  detail?: string;
}

/** A server in one of omp's own `mcp.json` files. Secret values stay in the main process. */
export interface McpServer {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  enabled: boolean;
}

/** What to add, or to save over the server of that name and scope. */
export interface McpServerInput {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  /** The whole set of names: `null` keeps the saved value, a name left out is removed. Omitted keeps all. */
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
}

export interface McpList {
  servers: McpServer[];
  /** After a change: when it takes effect. */
  effect?: string;
}

/** What `models` answers. */
export interface ModelList {
  models: ModelInfo[];
}

export interface UpdateState {
  /** A build newer than the running one is ready, or the code needs building. */
  available: boolean;
  /** Source mode: the code changed after the latest build. */
  needsRebuild: boolean;
  /** When that build was made, epoch ms. */
  builtAt?: number;
  /** Updating now would cut off work or a message still to be sent. */
  busy: boolean;
  mode: 'source' | 'installed' | 'portable';
}

/** A question in the app's own dialog, answered with the index of a button. */
export interface DialogRequest {
  id: string;
  title?: string;
  message: string;
  detail?: string;
  buttons: string[];
  /** The accented button, which Enter presses; the first if unset. */
  primary?: number;
  /** What Escape answers; the first button if unset. */
  cancelId?: number;
  kind?: 'question' | 'error' | 'warning';
}

export type Push =
  | { type: 'dialog'; dialog: DialogRequest }
  | { type: 'app'; app: AppSnapshot }
  | { type: 'session'; id: string; state: SessionState; agents: Record<string, AgentPatch> }
  | { type: 'focus'; sessionId: string }
  | { type: 'commands'; projectId: string; commands: CommandInfo[] }
  | { type: 'quota'; quota: Quota }
  | { type: 'update'; update: UpdateState }
  /** A setup terminal was closed: look at omp again. */
  | { type: 'recheck' }
  /** A terminal window was closed: models, commands and accounts may differ. */
  | { type: 'ompChanged' };

/** What the user still has to do before omp works: `install` it, or connect a model `provider`. */
export type SetupState = 'ready' | 'install' | 'provider';

/** omp's own installer: PowerShell on Windows, a shell on macOS and Linux. */
export const installCommand = (windows: boolean) => (windows ? 'irm https://omp.sh/install.ps1 | iex' : 'curl -fsSL https://omp.sh/install | sh');
