import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Bridge } from '../main/preload.ts';
import { type ArkrideCommand, routeCommand } from '../shared/commands.ts';
import { withoutBlocks } from '../shared/suggestions.ts';
import type {
  AgentMeta,
  AgentSnapshot,
  AppSnapshot,
  CommandInfo,
  ImageAttachment,
  Item,
  ModelInfo,
  Quota,
  SessionInfo,
  SessionSnapshot,
  SetupState,
  Status,
  UpdateState,
  WebuiCatalog,
} from '../shared/types.ts';
import { forgetChat, keepSessions, remember, views } from './chatMemory.ts';
import { pushDialog } from './dialogQueue.ts';
import { appendCompanionDraft, dropDrafts, holdDraftTiles } from './drafts.ts';
import { withMemory } from './projectMemory.ts';
import { addSent, recallList } from './recall.ts';
import { sidebarSessions } from './sessionOrder.ts';

declare global {
  interface Window {
    arkride: Bridge;
  }
}

export type Layout = 'main' | 'split' | 'workers';

/** Too narrow for the orchestrator and a worker side by side. */
export const NARROW = matchMedia('(width < 640px)');

interface State {
  app: AppSnapshot | null;
  projectId: string | null;
  sessionId: string | null;
  session: SessionSnapshot | null;
  layout: Layout;
  /** The worker shown on its own; null shows all of them as tiles. */
  workerId: string | null;
  /** `pinKey`s of the workers whose tiles stay after they finish; kept in localStorage. */
  pins: string[];
  /** `pinKey`s of the workers whose composer holds something unsent: their tiles stay. */
  drafts: string[];
  /** Sessions that finished while the user was not looking; kept in localStorage. */
  unread: string[];
  /** Folded projects and session groups in the sidebar; kept in localStorage. */
  folded: string[];
  /** The desktop opts in to following the selected browser's current tab. */
  followTab: boolean;
  /** The wide window's sidebar is put away; kept in localStorage. */
  sidebarHidden: boolean;
  models: ModelInfo[] | null;
  modelsError: string;
  /** What the saved Open WebUI address and key list; null until read. */
  webui: WebuiCatalog | null;
  webuiError: string;
  webuiLoading: boolean;
  /** omp's slash commands, by project id. */
  commands: Record<string, CommandInfo[]>;
  /** What the providers have left; null until first read. */
  quota: Quota | null;
  /** Whether a newer build of Arkride is waiting; null until first read. */
  update: UpdateState | null;
  settingsOpen: boolean;
  /** The dialog a command opened. */
  dialog: 'resume' | 'hotkeys' | 'advisor' | 'review' | null;
  /** Session removal awaiting confirmation when its isolated copy will be lost. */
  removeConfirmation: SessionInfo | null;
  /** A short confirmation that goes by itself. */
  notice: string;
  /**
   * What omp still needs; null until first checked, and the app shows meanwhile.
   * `workers`: omp became ready during onboarding, which still asks for the worker limit.
   */
  setup: SetupState | 'workers' | null;
  checkingSetup: boolean;
  /** The transcript picture shown full size. */
  enlarged: { src: string; alt: string } | null;
  error: string;
}

let state: State = {
  app: null,
  projectId: null,
  sessionId: null,
  session: null,
  layout: 'split',
  workerId: null,
  pins: JSON.parse(localStorage.getItem('pins') ?? '[]') as string[],
  drafts: [],
  unread: JSON.parse(localStorage.getItem('unread') ?? '[]') as string[],
  folded: JSON.parse(localStorage.getItem('folded') ?? '[]') as string[],
  sidebarHidden: localStorage.getItem('sidebarHidden') === 'true',
  followTab: (localStorage.getItem('followTab') ?? String(window.location?.protocol === 'chrome-extension:')) === 'true',
  models: null,
  modelsError: '',
  webui: null,
  webuiError: '',
  webuiLoading: false,
  commands: {},
  quota: null,
  update: null,
  settingsOpen: false,
  dialog: null,
  removeConfirmation: null,
  notice: '',
  setup: null,
  checkingSetup: false,
  enlarged: null,
  error: '',
};
const listeners = new Set<() => void>();

export function set(change: Partial<State>) {
  state = { ...state, ...change };
  // How the open session is shown, to show it so again.
  const { sessionId, layout, workerId } = state;
  if (sessionId && ('layout' in change || 'workerId' in change)) remember(views, sessionId, { layout, workerId });
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** `select` must return a value already in the state, not a new object. */
export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

/** Calls the main process; a failure shows in the error bar and rejects. */
export const call: Bridge['call'] = (method, ...args) =>
  window.arkride.call(method, ...args).catch((error: Error) => {
    set({ error: error.message.replace(/^Error invoking remote method '\w+': (Error: )?/, '') });
    throw error;
  });

function refuse(error: string) {
  set({ error });
  return Promise.reject(new Error(error));
}

let noticeTimer: number | undefined;

export function notify(notice: string) {
  clearTimeout(noticeTimer);
  set({ notice });
  noticeTimer = window.setTimeout(() => set({ notice: '' }), 2500);
}

/** Asks first when an isolated copy goes with it. The main process refuses while the session works. */
export function removeSession(entry: SessionInfo) {
  if (entry.hasCopy) {
    set({ removeConfirmation: entry });
    return;
  }
  return call('removeSession', entry.id);
}

/** The composer's pane, for the commands Arkride answers itself. */
export interface Pane {
  projectId: string;
  /** Absent on the new-session screen. */
  sessionId?: string;
  worker?: boolean;
  items: Item[];
  /** Passes the message to the pane's agent. */
  send: (text: string, images: ImageAttachment[], queue: boolean) => Promise<unknown>;
}

/** Without the punctuation or closing bracket of the sentence around it. */
function trimLink(link: string): string {
  const last = link.at(-1)!;
  const stray = '.,;:!?*'.includes(last) || (last === ')' && link.split('(').length < link.split(')').length);
  return stray ? trimLink(link.slice(0, -1)) : link;
}

function lastLink(items: Item[]) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind !== 'text' && item.kind !== 'user' && item.kind !== 'notice') continue;
    const link = item.text.match(/https?:\/\/[^\s<>"'`\]]+/g)?.at(-1);
    if (link) return trimLink(link);
  }
}

async function runCommand(name: Exclude<ArkrideCommand, 'isolated'>, args: string, { projectId, sessionId, items, send }: Pane, images: ImageAttachment[]) {
  switch (name) {
    case 'new':
      return openProject(projectId);
    case 'resume':
      return set({ dialog: 'resume' });
    case 'hotkeys':
      return set({ dialog: 'hotkeys' });
    case 'advisor-configure':
      return set({ dialog: 'advisor' });
    case 'exit':
      return call('quit');
  }
  const session = state.app!.sessions.find(entry => entry.id === sessionId);
  if (!session) return refuse('There is no session yet');
  switch (name) {
    case 'delete':
      return removeSession(session);
    case 'fork':
      return openSession(await call('forkSession', session.id));
    case 'copy': {
      const reply = items.findLast(item => item.kind === 'text');
      if (!reply) return refuse('There is no reply to copy yet');
      await navigator.clipboard.writeText(withoutBlocks(reply.text));
      return notify('Copied the last reply');
    }
    case 'open': {
      const link = lastLink(items);
      return link ? call('openLink', link) : refuse('There is no link to open here');
    }
    case 'queue':
      if (!args) return refuse('Write the message after /queue');
      if (routeCommand(args, state.commands[projectId]).kind !== 'omp') return refuse(`${args.split(/\s/, 1)[0]} can't be queued`);
      return send(args, images, true);
  }
}

/** Sends a composer's message, or runs the command it names when omp cannot over RPC. */
export function sendMessage(pane: Pane, text: string, images: ImageAttachment[], queue: boolean): Promise<unknown> {
  const route = routeCommand(text, state.commands[pane.projectId]);
  switch (route.kind) {
    case 'omp':
      return pane.send(pane.sessionId ? text : withMemory(pane.projectId, text), images, queue);
    case 'unavailable':
      return refuse(route.reason);
    case 'terminal':
      return call('openOmp', pane.projectId, route.name);
    case 'arkride':
      if (route.name === 'isolated') {
        if (pane.worker) return refuse('Use /isolated in the main message box');
        if (queue) return refuse("/isolated can't be queued");
        if (images.length) return refuse('/isolated takes text only');
        if (!route.args) return refuse('Write the task after /isolated');
        return pane.send(text, images, false);
      }
      return runCommand(route.name, route.args, pane, images);
  }
}

/** What the user wrote in the open session, if it is the project's: where its recall starts. */
function sentInSession(projectId: string) {
  const { app, session } = state;
  if (!session || app!.sessions.find(entry => entry.id === session.id)?.projectId !== projectId) return [];
  return session.agents[0]!.items.flatMap(item => {
    if (item.kind === 'user') return item.from === 'you' ? [item.text] : [];
    return item.kind === 'skill' && item.prompt ? [item.prompt] : [];
  });
}

export const recallFor = (projectId: string) => recallList(projectId, sentInSession(projectId));

export const recordSent = (projectId: string, text: string) =>
  addSent(
    projectId,
    text,
    sentInSession(projectId),
    state.app!.projects.map(project => project.id),
  );

/** A review belongs to the session on screen; leaving that closes it. */
const leaveReview = (sessionId: string | null) => (state.dialog === 'review' && sessionId !== state.sessionId ? { dialog: null } : {});

export function openProject(projectId: string) {
  set({ projectId, sessionId: null, session: null, workerId: null, ...leaveReview(null) });
}

function setFolded(folded: string[]) {
  localStorage.setItem('folded', JSON.stringify(folded));
  set({ folded });
}

export function setFollowTab(followTab: boolean) {
  localStorage.setItem('followTab', String(followTab));
  set({ followTab });
}

export function toggleSidebar() {
  const sidebarHidden = !state.sidebarHidden;
  localStorage.setItem('sidebarHidden', String(sidebarHidden));
  set({ sidebarHidden });
}

/** `id`: a project, or a session with others grouped under it. */
export function toggleFold(id: string) {
  setFolded(state.folded.includes(id) ? state.folded.filter(entry => entry !== id) : [...state.folded, id]);
}

export function collapseProjects(projectIds: Iterable<string>) {
  const folded = new Set(state.folded);
  for (const id of projectIds) folded.add(id);
  setFolded([...folded]);
}

function unfold(id: string | null) {
  if (id && state.folded.includes(id)) toggleFold(id);
}

/** Picks a folder to add, which may bring an archived project back, and shows it. */
export async function addProject(folder?: string) {
  const id = folder === undefined ? await call('addProject') : await call('addProject', folder);
  if (id) {
    unfold(id);
    openProject(id);
  }
  return id;
}

/** What asked for an answer must not be hidden behind the workers. */
const answerHidden = ({ layout, workerId }: { layout: Layout; workerId: string | null }) => layout === 'workers' || (layout === 'split' && !!workerId && NARROW.matches);

/** A sidebar shortcut. The session on screen is not opened again: that remounts its pane and loses what is half typed there. */
export function openShortcut({ id, needsInput }: SessionInfo) {
  if (id !== state.sessionId) void openSession(id, needsInput, false);
  else if (needsInput && answerHidden(state)) set({ layout: 'split', workerId: null });
}

/** `focused` brings the question it asks into view. `reveal` unfolds its project in the sidebar. */
export async function openSession(sessionId: string, focused = false, reveal = true) {
  const entry = state.app?.sessions.find(entry => entry.id === sessionId);
  const projectId = entry?.projectId ?? state.projectId;
  if (reveal) {
    unfold(projectId);
    // And the groups it is listed in.
    const { parents } = sidebarSessions(state.app?.sessions ?? []);
    for (let parent = parents.get(sessionId); parent; parent = parents.get(parent)) unfold(parent);
  }
  let view = views.get(sessionId) ?? { layout: 'split', workerId: null };
  if (focused && entry?.needsInput && answerHidden(view)) {
    view = { layout: 'split', workerId: null };
  }
  set({ projectId, sessionId, session: null, ...view, ...leaveReview(sessionId) });
  markRead(sessionId);
  const session = await call('openSession', sessionId);
  // Another window, or a run cut short, may have removed workers without this one forgetting them.
  for (const id of session.removed) forgetChat(pinKey(sessionId, id));
  if (state.sessionId === sessionId) set({ session });
}

export function showWorker(workerId: string | null) {
  set({ workerId, layout: state.layout === 'main' ? 'split' : state.layout });
}

/** Worker ids repeat between sessions. */
export const pinKey = (sessionId: string, workerId: string) => `${sessionId}/${workerId}`;

function setPins(pins: string[]) {
  localStorage.setItem('pins', JSON.stringify(pins));
  set({ pins });
}

export function togglePin(sessionId: string, workerId: string) {
  const key = pinKey(sessionId, workerId);
  setPins(state.pins.includes(key) ? state.pins.filter(pin => pin !== key) : [...state.pins, key]);
}

function setUnread(unread: string[]) {
  localStorage.setItem('unread', JSON.stringify(unread));
  set({ unread });
}

function markRead(sessionId: string | null) {
  if (sessionId && state.unread.includes(sessionId)) setUnread(state.unread.filter(id => id !== sessionId));
}

/** Marks what stopped working out of sight; drops what is gone or at work again. Call before `app` replaces the state's. */
function trackUnread(app: AppSnapshot) {
  const before = new Map(state.app?.sessions.map(entry => [entry.id, entry.status]));
  const unread = app.sessions
    .filter(({ id, status }) => {
      if (isActive(status)) return false;
      if (state.unread.includes(id)) return true;
      const was = before.get(id);
      return was !== undefined && isActive(was) && (id !== state.sessionId || document.hidden);
    })
    .map(entry => entry.id);
  if (String(unread) !== String(state.unread)) setUnread(unread);
}

// A worker's tile stays while its draft does.
holdDraftTiles(key => {
  set({ drafts: [...state.drafts, key] });
  return () => set({ drafts: state.drafts.filter(draft => draft !== key) });
});

/** For a removed worker, and with it the ones it started. */
export function forgetWorker(sessionId: string, workerId: string) {
  const key = pinKey(sessionId, workerId);
  setPins(state.pins.filter(pin => pin !== key && !pin.startsWith(`${key}.`)));
  dropDrafts(key);
  forgetChat(key);
}

/** Whichever window removed them, the drafts and chat memory of what is gone go too. */
function dropGoneDrafts(before: AppSnapshot, after: AppSnapshot) {
  for (const list of ['projects', 'sessions'] as const) {
    const kept = new Set(after[list].map(entry => entry.id));
    for (const { id } of before[list]) {
      if (kept.has(id)) continue;
      dropDrafts(id);
      forgetChat(id);
    }
  }
}

export async function loadModels(refresh: boolean) {
  set({ models: null, modelsError: '' });
  try {
    const { models } = await window.arkride.call('models', refresh);
    set({ models, modelsError: '' });
  } catch (error) {
    set({ modelsError: (error as Error).message.replace(/^.*?Error: /, '') });
  }
}

/** An error from the main process, without the words Electron puts before it. */
export const errorText = (error: unknown) => (error as Error).message.replace(/^.*?Error: /, '');

/** Counts what was put in place of the Open WebUI list, so an overtaken reply is dropped. */
let webuiLoad = 0;

/** Replaces the Open WebUI list, also for a load still under way; null forgets it. */
export function showWebui(webui: WebuiCatalog | null) {
  webuiLoad++;
  set({ webui, webuiError: '', webuiLoading: false });
}

/** Reads the Open WebUI list with the saved address and key; the one read before stays meanwhile. Null without a new one. */
export async function loadWebui() {
  const { settings, hasWebuiKey } = state.app!;
  if (!settings.webui.url || !hasWebuiKey) return null;
  const load = ++webuiLoad;
  set({ webuiError: '', webuiLoading: true });
  try {
    const webui = await window.arkride.call('webuiCatalog', settings.webui, '');
    if (load !== webuiLoad) return null;
    set({ webui, webuiLoading: false });
    return webui;
  } catch (error) {
    if (load === webuiLoad) set({ webui: null, webuiError: errorText(error), webuiLoading: false });
    return null;
  }
}

/** A fresh look asked for during a check, which may have begun before what prompted it. */
let checkAgain = false;

export async function checkSetup(refresh: boolean) {
  // Focus can arrive after Skip but before React removes the onboarding listener.
  // A new workspace still needs its initial check.
  if (state.setup === 'workers' || (refresh && state.setup === 'ready')) return;
  if (state.checkingSetup) {
    checkAgain ||= refresh;
    return;
  }
  set({ checkingSetup: true });
  try {
    const before = state.setup;
    const setup = await call('setup', refresh);
    // "Skip for now" may have been chosen meanwhile.
    if (before !== null && state.setup !== before) return;
    set({ setup: before && before !== 'ready' && setup === 'ready' ? 'workers' : setup });
  } finally {
    set({ checkingSetup: false });
    const again = checkAgain && state.setup !== 'ready';
    checkAgain = false;
    if (again) void checkSetup(true);
  }
}

/** Leaves onboarding: what failed to load without omp is read again. */
export function enterApp() {
  set({ setup: 'ready' });
  void loadModels(false);
  if (state.projectId) void loadCommands(state.projectId);
}

const loadingCommands = new Set<string>();

export async function loadCommands(projectId: string) {
  if (state.commands[projectId] || loadingCommands.has(projectId)) return;
  loadingCommands.add(projectId);
  try {
    const commands = await window.arkride.call('commands', projectId);
    set({ commands: { ...state.commands, [projectId]: commands } });
  } catch {
    // The composer offers no list; the next call tries again.
  } finally {
    loadingCommands.delete(projectId);
  }
}

/** Resync after a worker reconnect without adding listeners again or discarding drafts. */
export async function refreshWorkspace() {
  const app = await call('snapshot');
  if (state.app) dropGoneDrafts(state.app, app);
  trackUnread(app);
  const sessionId = state.sessionId;
  const open = app.sessions.find(entry => entry.id === sessionId);
  set({ app, ...(!open && { sessionId: null, session: null, ...leaveReview(null) }) });
  if (open) await openSession(open.id, false, false);
  void checkSetup(false);
}

export async function start() {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) markRead(state.sessionId);
  });
  window.arkride.onCompanionDraft?.(async draft => {
    const id = draft.sessionId ?? state.sessionId;
    const key = id ?? state.projectId;
    if (!key || state.setup !== 'ready') return false;
    if (id) {
      if (!state.app?.sessions.some(entry => entry.id === id)) return false;
      if (state.session?.id !== id) await openSession(id);
      if (state.session?.id !== id) return false;
      set({ layout: 'split', workerId: null });
    }
    appendCompanionDraft(key, draft);
    return true;
  });
  window.arkride.onPush(message => {
    if (message.type === 'app') {
      if (state.app) dropGoneDrafts(state.app, message.app);
      trackUnread(message.app);
      const open = state.sessionId ? message.app.sessions.find(entry => entry.id === state.sessionId) : undefined;
      const gone = state.sessionId && !open;
      // A review is of the copy: left open without one, it would come back with the next.
      const uncopied = open && !open.hasCopy && state.dialog === 'review';
      set({ app: message.app, ...(gone ? { sessionId: null, session: null, ...leaveReview(null) } : uncopied ? { dialog: null } : {}) });
    } else if (message.type === 'focus') {
      void openSession(message.sessionId, true);
    } else if (message.type === 'commands') {
      set({ commands: { ...state.commands, [message.projectId]: message.commands } });
    } else if (message.type === 'quota') {
      set({ quota: message.quota });
    } else if (message.type === 'update') {
      set({ update: message.update });
    } else if (message.type === 'dialog') {
      pushDialog(message.dialog);
    } else if (message.type === 'recheck') {
      void checkSetup(true);
    } else if (message.type === 'ompChanged') {
      // A login or a changed setting in the terminal can change all of these.
      void loadModels(true);
      set({ commands: {} });
      if (state.projectId) void loadCommands(state.projectId);
      void checkSetup(true);
    } else if (state.session?.id === message.id) {
      const known = new Set(state.session.agents.map(agent => agent.meta.id));
      const agents = state.session.agents.map((agent): AgentSnapshot => {
        const patch = message.agents[agent.meta.id];
        if (!patch) return agent;
        const items = agent.items.slice(0, patch.length);
        for (const [index, item] of patch.items) items[index] = item;
        return { meta: patch.meta ?? agent.meta, items, reports: patch.reports ?? agent.reports };
      });
      for (const [id, patch] of Object.entries(message.agents)) {
        if (!known.has(id) && patch.meta) agents.push({ meta: patch.meta, items: patch.items.map(([, item]) => item) });
      }
      set({ session: { id: message.id, ...message.state, agents } });
    }
  });
  // Not awaited, and silent: the panel stays empty without it. A push that came first is newer.
  window.arkride.call('quota').then(
    quota => {
      if (!state.quota) set({ quota });
    },
    () => {},
  );
  window.arkride.call('updateState').then(
    update => {
      if (!state.update) set({ update });
    },
    () => {},
  );
  const app = await call('snapshot');
  keepSessions(new Set(app.sessions.map(entry => entry.id)));
  trackUnread(app);
  // The one viewed last, else the one that changed last.
  const viewed = [...views.keys()].at(-1);
  const latest = app.sessions.find(entry => entry.id === viewed) ?? app.sessions.toSorted((a, b) => b.updatedAt - a.updatedAt)[0];
  set({ app, projectId: latest?.projectId ?? app.projects[0]?.id ?? null });
  if (latest) void openSession(latest.id, false, false);
  void loadModels(false);
  void loadWebui();
  void checkSetup(false);
}

/** The current time, updated each `every` milliseconds while `active`. */
export function useNow(active: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [active, every]);
  return now;
}

/** omp's words. */
export const STATUS_LABEL: Record<Status, string> = {
  idle: 'idle',
  running: 'running',
  waiting: 'waiting',
  completed: 'done',
  failed: 'failed',
  aborted: 'aborted',
};

/** An Open WebUI worker waits only for the user; the orchestrator waits for its workers. */
export const dotStatus = ({ kind, status }: AgentMeta) => (kind === 'webui' && status === 'waiting' ? 'needs' : status);

/** `Alpha.Beta` was started by `Alpha`; an id without a dot by the orchestrator, given as ''. */
export const parentOf = (id: string) => id.slice(0, Math.max(0, id.lastIndexOf('.')));

/** Depth-first: each worker is followed by the workers it started. */
export function workerTree(workers: AgentMeta[]) {
  const ids = new Set(workers.map(worker => worker.id));
  const children = new Map<string, AgentMeta[]>();
  for (const worker of workers) {
    // A worker whose parent is not listed goes to the top level, so none is dropped.
    const parent = parentOf(worker.id);
    const key = ids.has(parent) ? parent : '';
    const siblings = children.get(key);
    if (siblings) siblings.push(worker);
    else children.set(key, [worker]);
  }
  const rows: { meta: AgentMeta; depth: number }[] = [];
  const visit = (parent: string, depth: number) => {
    for (const meta of children.get(parent) ?? []) {
      rows.push({ meta, depth });
      visit(meta.id, depth + 1);
    }
  };
  visit('', 0);
  return rows;
}

export const isActive = (status: Status) => status === 'running' || status === 'waiting';

/** A command only runs inside a running worker, a skill also starts a finished one, and Arkride's own work in any. */
export const workerCommands = (commands: CommandInfo[], meta: AgentMeta) =>
  commands.filter(command => command.source === 'arkride' || command.source === 'terminal' || (meta.kind === 'omp' && isActive(meta.status) ? command.worker : command.source === 'skill'));

/** Why this worker cannot take the command `text` starts with, or ''. */
export function commandProblem(text: string, commands: CommandInfo[], meta: AgentMeta, queue: boolean) {
  if (!text.startsWith('/')) return '';
  const word = text.slice(1).split(/\s/, 1)[0]!;
  const named = (command: CommandInfo) => command.name === word || !!command.aliases?.includes(word);
  const command = commands.find(named);
  if (!command) return '';
  // A queued message is held until the worker has finished, when only skills work.
  if (queue && isActive(meta.status)) return command.source === 'skill' ? '' : `/${command.name} can't be queued for a worker`;
  if (workerCommands(commands, meta).some(named)) return '';
  return isActive(meta.status) ? `/${command.name} only works for the orchestrator` : `/${command.name} only works while ${meta.id} is running`;
}

export const shownWorkers = (session: SessionSnapshot) => session.agents.slice(1).filter(agent => !session.removed.includes(agent.meta.id));

/** The workers that get a tile: while the orchestrator works, only those at work (themselves or below), pinned or with a draft. */
export function tileWorkers(session: SessionSnapshot, pins: string[], drafts: string[]) {
  const workers = shownWorkers(session);
  if (!isActive(session.agents[0]!.meta.status)) return workers;
  const busy = workers.filter(({ meta }) => isActive(meta.status)).map(({ meta }) => meta.id);
  return workers.filter(({ meta }) => {
    const key = pinKey(session.id, meta.id);
    return pins.includes(key) || drafts.includes(key) || busy.some(id => id === meta.id || id.startsWith(`${meta.id}.`));
  });
}

/** As omp writes times: `184ms`, `6.2s`, `1m36s`. */
export function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m${seconds % 60}s` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

/** A count that is still going: whole seconds in its first minute. */
export const formatElapsed = (ms: number) => (ms < 60_000 ? `${Math.floor(ms / 1000)}s` : formatDuration(ms));

export const formatTokens = (count: number) => (count < 1000 ? `${count}` : count < 1e6 ? `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}K` : `${+(count / 1e6).toFixed(1)}M`);

export const formatCost = (cost: number) => `$${cost.toFixed(cost < 1 ? 3 : 2)}`;

/** `provider/some-model:level` without its provider. */
export const shortModel = (model: string) => model.slice(model.indexOf('/') + 1);
