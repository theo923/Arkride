import type { CommandInfo, ShellStep, Status, TodoPhase, UiRequest } from '../shared/types.ts';

/** The parts of omp's RPC protocol and session files that Arkride reads (omp://rpc.md). */

export interface Block {
  type: string;
  text?: string;
  thinking?: string;
  /** A thinking block that is really prose for the user, written between tool calls; known only once the block ends. */
  narration?: boolean;
  duration?: number;
  /** Images only: base64, or `blob:sha256:<hex>` in a session file. */
  data?: string;
  mimeType?: string;
  /** Tool calls only. */
  id?: string;
  name?: string;
  arguments?: unknown;
}

export interface Message {
  /** Who answered, on an assistant message. */
  provider?: string;
  model?: string;
  role: string;
  content: string | Block[];
  attribution?: string;
  synthetic?: boolean;
  display?: boolean;
  /** Custom messages only. */
  customType?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: ToolDetails;
  /** Tool results that did nothing. */
  noop?: boolean;
  useless?: boolean;
  /** Epoch ms when the message was started. */
  timestamp?: number;
  /** Assistant messages only. */
  duration?: number;
}

export interface ToolDetails {
  /** A `skill-prompt` custom message: the skill, and the `/skill:name …` the user typed. */
  name?: string;
  prompt?: string;
  phases?: TodoPhase[];
  diff?: string;
  wallTimeMs?: number;
  exitCode?: number;
  matchCount?: number;
  fileCount?: number;
  timeoutSeconds?: number;
  /** `read` gives the plain text and where it starts, `grep` and `glob` the text alone. */
  displayContent?: string | { text?: string; startLine?: number };
  trace?: ShellTrace;
}

/** What omp saw a bash script do. Offsets are UTF-8 bytes, relative to the unit's `at`. */
export interface ShellTrace {
  units?: {
    at: number;
    nodes?: { k: string; lo: number; hi: number; state: ShellStep['state']; st?: number; ns?: number; runs?: number }[];
  }[];
  script?: string;
}

interface ToolResult {
  content?: Block[];
  details?: ToolDetails;
  noop?: boolean;
  useless?: boolean;
}

export interface StreamChange {
  type: string;
  contentIndex?: number;
  delta?: string;
  content?: string;
  block?: Block;
  toolCall?: Block;
  message?: Message;
}

/** Events of one agent, the orchestrator or a worker. */
export type AgentEvent =
  | { type: 'agent_start' | 'turn_start' | 'model_changed' }
  | { type: 'agent_end'; isTerminal?: boolean; awaitingAsyncWork?: boolean }
  | { type: 'turn_end' }
  | { type: 'message_start' | 'message_end'; message: Message }
  | { type: 'message_update'; message?: Partial<Message>; assistantMessageEvent: StreamChange }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown; intent?: string }
  | { type: 'tool_execution_update'; toolCallId: string; toolName: string; partialResult?: ToolResult }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; result?: ToolResult; isError?: boolean }
  | { type: 'notice'; level?: string; message: string }
  | { type: 'ttsr_triggered'; rules: { name: string; content: string }[] }
  | { type: 'auto_retry_start'; errorMessage?: string; delayMs?: number }
  | { type: 'auto_retry_end'; success: boolean; finalError?: string }
  | { type: 'retry_fallback_applied'; from: string; to: string; reason?: string }
  | { type: 'auto_compaction_end' | 'manual_compaction_end'; result?: unknown; action?: string; aborted?: boolean; skipped?: boolean }
  | { type: 'todo_updated'; phases: TodoPhase[] }
  | { type: 'queue_update'; steering: string[]; followUp: string[] };

export interface WorkerProgress {
  status: 'pending' | Status;
  assignment?: string;
  task?: string;
  currentTool?: string;
  lastIntent?: string;
  tokens?: number;
  cost?: number;
  contextTokens?: number;
  contextWindow?: number;
  resolvedModel?: string;
}

export type UiFrame = Omit<UiRequest, 'method'> & { type: 'extension_ui_request'; method: string; targetId?: string; url?: string };

export type HostToolCall = { type: 'host_tool_call'; id: string; toolCallId: string; toolName: string; arguments: Record<string, unknown> };

/** A slash command as omp lists it. */
export type RawCommand = Omit<CommandInfo, 'worker'>;

/** Frames that concern the whole session. */
export type Frame =
  | AgentEvent
  | { type: 'ready' }
  | { type: 'response'; id: string; success: boolean; data?: unknown; error?: string }
  | { type: 'rpc_chunk'; chunkId: string; index: number; count: number; byteLength: number; data: string }
  | { type: 'prompt_result'; status: 'completed' | 'aborted' | 'error'; error?: { message: string }; sessionSettled?: boolean }
  | { type: 'session_settled' }
  | { type: 'command_output'; text?: string }
  | { type: 'available_commands_update'; commands: RawCommand[] }
  | { type: 'btw_record'; record: { id: string; question: string; answer: string; status: string; error?: string } }
  | { type: 'btw_delta' }
  | { type: 'subagent_lifecycle'; payload: { id: string; agent: string; parentToolCallId?: string; status: string } }
  | { type: 'subagent_progress'; payload: { agent: string; parentToolCallId?: string; assignment?: string; progress: WorkerProgress & { id: string } } }
  | { type: 'subagent_event'; payload: { id: string; event: AgentEvent } }
  | HostToolCall
  | { type: 'host_tool_cancel'; targetId: string }
  | UiFrame;

interface ContextUsage {
  percent: number | null;
  contextWindow?: number;
}

export interface OmpState {
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  contextUsage?: ContextUsage;
  sessionFile?: string;
  todoPhases?: TodoPhase[];
  advisorEnabled?: boolean;
}

export interface OmpStats {
  cost: number;
  tokens: { input: number; output: number; cacheWrite: number };
  contextUsage?: ContextUsage;
}

/** One line of a session file. */
export interface Entry {
  type: string;
  id: string;
  parentId?: string | null;
  timestamp: string;
  message?: Message;
  model?: string;
  agent?: string;
  task?: string;
  resolvedModel?: string;
  parentToolCallId?: string;
  /** `custom` and `custom_message` entries only. */
  customType?: string;
  /** `custom_message` entries only, as are the next two. */
  content?: string | Block[];
  display?: boolean;
  details?: ToolDetails;
}
