import type { AgentMeta, Item } from './types.ts';

export type CompanionMood = 'idle' | 'running' | 'waiting' | 'completed' | 'failed';
export type CompanionActivity = 'thinking' | 'writing' | 'reading' | 'editing' | 'command' | 'searching' | 'browsing' | 'delegating';

export interface CompanionState {
  mood: CompanionMood;
  /** Only while mood is 'running'. */
  activity?: CompanionActivity;
  /** Session title; '' when idle. */
  title: string;
  /** One short line of what is happening; '' when idle. */
  detail: string;
  /** Workers of that session at work now. */
  workers: number;
  /** Further sessions at work or waiting. */
  others: number;
  /** 0-100, absent while unknown. */
  progress?: number;
}

export interface CompanionBridge {
  onState(listener: (state: CompanionState) => void): void;
  /** Call once the listener is set; main answers with the current state. */
  ready(): void;
  /** Bring Arkride forward on the session shown. */
  open(): void;
  /** Show the companion's context menu. */
  menu(): void;
  /** Move the window by this many screen pixels. */
  move(dx: number, dy: number): void;
  /** true while the pointer is over something drawn; elsewhere clicks pass through the window. */
  hover(over: boolean): void;
}

/** Width and height of the companion window. */
export const COMPANION_SIZE = 260;

/** A live session, as far as the companion needs it. */
export interface CompanionSession {
  id: string;
  title: string;
  updatedAt: number;
  needsInput: boolean;
  busy: boolean;
  agents: readonly { meta: AgentMeta; items: readonly Item[] }[];
}

type Agent = CompanionSession['agents'][number];
type LiveItem = Extract<Item, { kind: 'tool' | 'text' | 'thinking' }>;

const TOOLS: Record<string, CompanionActivity> = {
  read: 'reading',
  grep: 'searching',
  glob: 'searching',
  web_search: 'searching',
  write: 'editing',
  edit: 'editing',
  ast_edit: 'editing',
  bash: 'command',
  eval: 'command',
  browser: 'browsing',
  browser_tab: 'browsing',
  task: 'delegating',
  wait: 'delegating',
};

const LABELS: Record<CompanionActivity, string> = {
  thinking: 'Thinking',
  writing: 'Writing',
  reading: 'Reading files',
  editing: 'Editing files',
  command: 'Running a command',
  searching: 'Searching',
  browsing: 'Browsing',
  delegating: 'Waiting for workers',
};

const DETAIL_MAX = 80;
/** What is live belongs to the running turn, at the end of the transcript. */
const LIVE_SCAN = 50;

function liveItem(items: readonly Item[]): LiveItem | undefined {
  for (let i = items.length - 1; i >= 0 && i >= items.length - LIVE_SCAN; i--) {
    const item = items[i]!;
    if (item.kind === 'tool') {
      if (item.status === 'running') return item;
    } else if ((item.kind === 'text' || item.kind === 'thinking') && item.live) return item;
  }
}

function activityOf(item: LiveItem | undefined, workers: number): CompanionActivity {
  if (item?.kind === 'text') return 'writing';
  if (item?.kind !== 'tool') return 'thinking';
  const activity = TOOLS[item.name] ?? 'thinking';
  return activity === 'delegating' && !workers ? 'thinking' : activity;
}

/** The orchestrator while it runs itself, else the worker started last. */
function busyAgent(main: Agent, agents: readonly Agent[]) {
  if (main.meta.status === 'running') return main;
  let worker: Agent | undefined;
  for (const agent of agents) {
    if (agent !== main && agent.meta.status === 'running' && (!worker || (agent.meta.startedAt ?? 0) > (worker.meta.startedAt ?? 0))) worker = agent;
  }
  return worker ?? main;
}

function describe(session: CompanionSession, mood: Exclude<CompanionMood, 'idle'>, others: number): CompanionState {
  const main = session.agents.find(agent => agent.meta.id === 'main');
  let workers = 0;
  for (const { meta } of session.agents) if (meta.id !== 'main' && (meta.status === 'running' || meta.status === 'waiting')) workers++;
  const state: CompanionState = { mood, title: session.title || 'New session', detail: '', workers, others };
  if (mood === 'completed') state.detail = 'Done';
  else if (mood === 'failed') state.detail = 'Stopped with an error';
  else {
    const percent = main?.meta.progressPercent;
    if (percent !== undefined) state.progress = Math.min(100, Math.max(0, Math.round(percent)));
    if (mood === 'waiting') state.detail = 'Needs your answer';
    else if (main) {
      const actor = busyAgent(main, session.agents);
      const item = liveItem(actor.items);
      const activity = activityOf(item, workers);
      // `meta.activity` is a sentence, or a bare tool name, which says less than the label.
      const own = activity === 'thinking' && /^[A-Z]/.test(actor.meta.activity) ? actor.meta.activity : LABELS[activity];
      const detail = (item?.kind === 'tool' && item.intent) || own;
      state.activity = activity;
      state.detail = detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX - 1)}…` : detail;
    }
  }
  return state;
}

/** Finished after the user last looked. A run the user stopped is not news. */
function unseen(session: CompanionSession, seenAt: number) {
  const status = session.agents.find(agent => agent.meta.id === 'main')?.meta.status;
  if (status !== 'completed' && status !== 'failed') return;
  return session.agents.some(({ meta }) => (meta.endedAt ?? 0) > seenAt) ? status : undefined;
}

/**
 * What the companion shows: a session waiting for the user, else one at work, else one that finished since `seenAt`;
 * among several of a kind the latest. `sessionId` is the one shown.
 */
export function companionState(sessions: Iterable<CompanionSession>, seenAt: number): { state: CompanionState; sessionId?: string } {
  let best: { session: CompanionSession; mood: Exclude<CompanionMood, 'idle'>; rank: number } | undefined;
  let active = 0;
  for (const session of sessions) {
    let mood: Exclude<CompanionMood, 'idle'> | undefined;
    let rank = 1;
    if (session.needsInput) [mood, rank] = ['waiting', 3];
    else if (session.busy) [mood, rank] = ['running', 2];
    else mood = unseen(session, seenAt);
    if (!mood) continue;
    if (rank > 1) active++;
    if (!best || rank > best.rank || (rank === best.rank && session.updatedAt > best.session.updatedAt)) best = { session, mood, rank };
  }
  if (!best) return { state: { mood: 'idle', title: '', detail: '', workers: 0, others: 0 } };
  return { state: describe(best.session, best.mood, best.rank > 1 ? active - 1 : 0), sessionId: best.session.id };
}

/** `position`, moved as little as needed for the whole window to be inside `area`. */
export function clampCompanion({ x, y }: { x: number; y: number }, area: { x: number; y: number; width: number; height: number }) {
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - COMPANION_SIZE))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - COMPANION_SIZE))),
  };
}
