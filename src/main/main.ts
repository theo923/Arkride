import type * as ElectronRuntime from 'electron';
import type * as TrayRuntime from './background.ts';
import type * as CompanionRuntime from './companion.ts';
import { projectFolder, startWeb, webCipher } from './web.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isolatedCommand, TERMINAL_COMMANDS, type TerminalCommand } from '../shared/commands.ts';
import { toggled } from '../shared/accountAccess.ts';
import { hasIsolated, ISOLATED_PROVIDER, isolatedId, type IsolatedInput, type IsolatedProvider } from '../shared/isolated.ts';
import { snapshotRouting } from '../shared/sessionRouting.ts';
import type {
  AdvisorFile,
  AgentSnapshot,
  AppSnapshot,
  Assignment,
  CommandInfo,
  DialogRequest,
  ImageAttachment,
  McpScope,
  McpServerInput,
  ModelChoice,
  ModelList,
  Project,
  ProjectFinalized,
  Push,
  QueuedMessage,
  Quota,
  SessionRouting,
  Settings,
  UiAnswer,
  UpdateState,
  WorkerLimit,
  WorkspaceFile,
  WorkspaceReview,
} from '../shared/types.ts';
import { installCommand } from '../shared/types.ts';
import { readAdvisorFile, saveAdvisorFile, watchdogFiles } from './advisor.ts';
import { isPrivateModel as registeredPrivateModel, listIsolated, migrateIsolatedModel, removeIsolated, resolveIsolated, saveIsolated } from './isolatedProfiles.ts';
import type { Background, Work } from './background.ts';
import { captureBehindWindow } from './capture.ts';
import { BrowserBridge, dispatch } from './browserBridge.ts';
import { registerBrowser, withdrawEndpoint } from './nativeBrowser.ts';
import type { BrowserActionRequest } from '../shared/browser.ts';
import { OrbitBridge, type OrbitHost } from './orbitBridge.ts';
import { adoptDataFolder, dropWebuiModels } from './migrate.ts';
import { dropSessionImages, imageExtension, readSessionImage } from './image.ts';
import { openLocalPath } from './localPath.ts';
import { clampReportMinutes, clampTokenCheck, clampWorkers } from '../shared/limits.ts';
import { listMcp, type McpFiles, projectMcpFile, removeMcp, saveMcp, setMcpEnabled, userMcpFile } from './mcp.ts';
import { adoptLoginPath, findOmp, listCommands, listModels, readQuota } from './omp.ts';
import { appendLog, createSaver } from './persist.ts';
import { pendingDialogs, queueDialog, resendDialogs, resolveDialog, showDialog } from './dialogs.ts';
import { chooseWork, closeWork, requireReview } from './openItems.ts';
import { conflictPrompt, type MergeToolArgs } from './prompt.ts';
import { cleanFallbacks } from './accountAccess.ts';
import { selects } from './accountPriority.ts';
import { finalizedNote, finalizeInTurn, finalizeMerged, reservedBy, Session, type SessionHost, type SessionRecord, startedWork } from './session.ts';
import { loginCommand, ompCommand, openTerminal, setupState } from './setup.ts';
import { Store } from './store.ts';
import { codeChanged, installUpdate, newerBuild, readStamp, rebuild, updateMode } from './update.ts';
import { requireIdleTools, toolUpdates } from './toolUpdates.ts';
import { forLog, OpenWebUI } from './webui.ts';
import { type Applied, type Workspace, Workspaces } from './workspace.ts';
import { measureStorage } from './storage.ts';
import { storageHandlers } from './storageHandlers.ts';
import { cleanStaleTemp, tempUsage } from './tempCleanup.ts';
import { type ArchivedProject, findArchived } from './archive.ts';
import { boardTools } from './boardTools.ts';
import { Dispatch, lastAnswer } from './dispatch.ts';
import { loadHistory } from './history.ts';
import { readPerformance } from './performance.ts';
import type { MissionHost } from './missionHost.ts';
import { checkpointBusy, cleanupPreviews, workspaceTools } from './workspaceTools.ts';
import { remotePreview } from '../shared/remotePreview.ts';
import { openPeer } from './peer.ts';
import { watchRenderer } from './rendererRecovery.ts';

// The same bundle runs under Node in the container, where Electron is not installed.
const web = !process.versions.electron;
function desktop(): typeof ElectronRuntime {
  if (web) throw new Error('This action requires Arkride desktop.');
  return require('electron');
}
const tray: typeof TrayRuntime | undefined = web ? undefined : require('./background.ts');
const companions: typeof CompanionRuntime | undefined = web ? undefined : require('./companion.ts');
const data = process.env.ARKRIDE_DATA || (web ? '/config/arkride' : adoptDataFolder(desktop().app.getPath('appData')));
if (!web) desktop().app.setPath('userData', data);
const primary = web || desktop().app.requestSingleInstanceLock();
// A duplicate has no windows or work to drain. Exit before desktop setup.
if (!primary) desktop().app.exit(0);
const workspaces = new Workspaces(join(data, 'workspaces'));

const MAC = process.platform === 'darwin';
const WINDOWS = process.platform === 'win32';
const PAGE = join(__dirname, '../renderer/index.html');
const MODEL_DATES: Record<string, string> = JSON.parse(readFileSync(join(__dirname, 'model-dates.json'), 'utf8'));
const QUOTA_EVERY_MS = 60_000;
/** Coming back to the window reads the quota again when the last read is older than this. */
const QUOTA_STALE_MS = 10_000;
/** After an agent finishes, so that what it used has reached the provider's figures. */
const QUOTA_AFTER_WORK_MS = 3000;
const UPDATE_EVERY_MS = 30_000;
/** Read once: a rebuild replaces the file under the running app. */
const BUILD = web ? null : readStamp(join(__dirname, '../build.json'));
const MODE = updateMode(web || desktop().app.isPackaged, process.execPath, process.env);
let window: ElectronRuntime.BrowserWindow | null = null;
let background: Background | null = null;
let recoverOnReveal: (() => void) | undefined;
let companion: CompanionRuntime.Companion | undefined;
/** A quit is under way: closing the window no longer hides it. */
let quitting = false;
let store: Store;
let orbit: OrbitBridge | undefined;
let models: Promise<ModelList> | null = null;
/** Slash commands by project path: they depend on the project's skills and command files. */
const commandLists = new Map<string, Promise<CommandInfo[]>>();
const sessions = new Map<string, Session>();
let quota: Quota = { accounts: [] };
let quotaRun: Promise<Quota> | null = null;
/** When the last read ended; 0 before the first one has. */
let quotaReadAt = 0;
let quotaTimer: NodeJS.Timeout | undefined;
let quotaSoon: NodeJS.Timeout | undefined;
let found = newerBuild(BUILD, MODE);
/** Source mode: the code changed after the latest build. */
let stale = false;
let update: UpdateState | null = null;
let updating = false;
/** The update is still only building: nothing has been stopped, and it may fail. */
let building = false;
let updateTimer: NodeJS.Timeout | undefined;

let peer: AppSnapshot['peer'];
let closePeer: (() => void) | undefined;

const desktopIsolatedEnabled = !web && WINDOWS && process.env.ARKRIDE_NETWORK_SANDBOX !== '1';

function isPrivateModel(model: string) {
  return desktopIsolatedEnabled ? registeredPrivateModel(model) : ISOLATED_PROVIDER.test(model);
}

function migratePrivateRoles(project: Project, records: SessionRecord[]) {
  for (const record of records) {
    if (record.projectId !== project.id) continue;
    for (const role of [record.planner, ...record.workers]) {
      if (!isPrivateModel(role.model)) continue;
      if (!isolatedId(role.model)) {
        const migrated = migrateIsolatedModel(role.model, project.path);
        if (isolatedId(migrated)) role.model = migrated;
      }
      record.desktopOnly = true;
    }
  }
}

let changingProfile = false;

// Cache only picker visibility. Assignment and launch always recheck the profile.
let pickerProjects = new Map<string, string>();
let isolatedProviders: IsolatedProvider[] | undefined;

function desktopSnapshot(update?: AppSnapshot): AppSnapshot {
  const app = update ?? fullSnapshot();
  if (desktopIsolatedEnabled && (!update || !isolatedProviders || app.projects.length !== pickerProjects.size || app.projects.some(({ id, path }) => pickerProjects.get(id) !== path))) {
    pickerProjects = new Map(app.projects.map(({ id, path }) => [id, path]));
    isolatedProviders = listIsolated(app.projects);
  }
  return { ...app, ...(peer && { peer }), ...(desktopIsolatedEnabled && { isolatedProviders }) };
}

function push(message: Push) {
  if (message.type === 'app') browser.push({ type: 'app', app: publicSnapshot(message.app) });
  else if (message.type === 'session' ? !privateSession(message.id) : message.type !== 'focus' || !privateSession(message.sessionId)) browser.push(message);
  if (window && !window.isDestroyed()) {
    window.webContents.send('push', message.type === 'app' ? { type: 'app', app: desktopSnapshot(message.app) } : message);
  }
  if (message.type === 'session' || message.type === 'app') companion?.refresh();
}

/** Never two reads at once: asking during one joins it. */
function refreshQuota(): Promise<Quota> {
  quotaRun ??= readQuota(host.omp, store.folder)
    .then(
      (accounts): Quota => ({ accounts: accounts.filter(account => !isPrivateModel(account.provider)) }),
      (error: Error): Quota => ({ accounts: quota.accounts, error: error.message }),
    )
    .then(next => {
      quotaRun = null;
      quotaReadAt = Date.now();
      if (!isDeepStrictEqual(next, quota)) {
        quota = next;
        push({ type: 'quota', quota });
      }
      return quota;
    });
  return quotaRun;
}

/** For when something changed: a read already under way may hold the figures from before it. */
function refreshQuotaAgain(): Promise<Quota> {
  return (quotaRun ?? Promise.resolve()).then(refreshQuota);
}

function refreshStaleQuota() {
  if (Date.now() - quotaReadAt > QUOTA_STALE_MS) void refreshQuota();
}

function work(): Work[] {
  return [...sessions.values()].filter(entry => entry.hasWork).map(({ record, needsInput }) => ({ title: record.title, needsInput }));
}

function updateState(): UpdateState {
  return {
    available: found !== null || stale,
    needsRebuild: stale,
    ...(found && { builtAt: found.builtAt }),
    busy: work().length > 0,
    mode: MODE,
  };
}

/** Brings the window up; on macOS it may have been closed while the app stayed. */
function reveal() {
  if (!window) createWindow();
  else {
    background?.show();
    recoverOnReveal?.();
  }
}

/** Quit, chosen in the tray or the macOS app menu. */
async function confirmQuit() {
  const busy = work().length;
  if (busy) {
    reveal(); // The question is asked in the window.
    const choice = await showDialog(window, {
      id: randomUUID(),
      buttons: ['Stop and quit', 'Keep running'],
      primary: 1,
      cancelId: 1,
      message: busy === 1 ? 'A session is still working' : `${busy} sessions are still working`,
      detail: 'Quitting stops the orchestrator and its workers. You can resume from the saved transcript.',
    });
    if (choice === 1) return;
  }
  desktop().app.quit();
}

function publishUpdate() {
  const next = updateState();
  if (isDeepStrictEqual(next, update)) return;
  update = next;
  push({ type: 'update', update });
}

async function checkForUpdate() {
  const changed = await codeChanged(BUILD, MODE);
  // A build under way removes the stamp: what the button says stays as it was.
  if (updating) return;
  found = newerBuild(BUILD, MODE);
  stale = changed;
  publishUpdate();
}

function privateSession(id: string) {
  const record = sessions.get(id)?.record ?? store.data.sessions.find(entry => entry.id === id);
  return record && (record.desktopOnly || hasIsolated(record));
}

function requirePublic(id: string) {
  if (privateSession(id)) throw new Error('This session is only available on the desktop.');
}

function publicSnapshot(app: AppSnapshot): AppSnapshot {
  // fullSnapshot preserves the store's session order.
  return {
    ...app,
    sessions: app.sessions.filter((_, i) => {
      const record = store.data.sessions[i]!;
      return !record.desktopOnly && !hasIsolated(record);
    }),
  };
}

function snapshot() {
  return publicSnapshot(fullSnapshot());
}

function fullSnapshot(): AppSnapshot {
  const { projects, settings } = store.data;
  return {
    projects,
    settings,
    // False for a key that cannot be read, so that Settings asks for it again.
    hasWebuiKey: store.webuiKey !== '',
    webuiKeyUnreadable: store.webuiKeyUnreadable,
    finalizingProjects: [...finalizingProjects.keys()],
    sessions: store.data.sessions.map(record => {
      const { id, projectId, title, updatedAt, planner, workers, workersOff, routing, approval, isolated, advisor, suggestions, summary, openItems, workspace, finalized, mergedInto, merge } = record;
      const live = sessions.get(id);
      let completedAt = record.completedAt;
      if (completedAt === undefined && record.reports?.at(-1)?.completedAt === updatedAt) completedAt = updatedAt;
      return {
        id,
        projectId,
        title,
        updatedAt,
        completedAt: completedAt ?? undefined,
        planner,
        workers,
        workersOff,
        routing,
        approval,
        isolated,
        hasCopy: !!workspace,
        hasChanges: !!workspace && changedCopies.has(id),
        finalized,
        mergedInto,
        finalizing: finalizing.has(id),
        mergingFiles: merging.has(id),
        inBatch: !!workspace && !!finalizingProjects.get(projectId)?.has(id),
        mergeSources: merge?.sources,
        advisor,
        suggestions,
        summary,
        openItems,
        status: live?.status ?? 'idle',
        needsInput: live?.needsInput ?? false,
        running: !!live && (live.isBusy || live.needsInput),
      };
    }),
  };
}

function ask(request: DialogRequest) {
  if (!web) return showDialog(window, request);
  return queueDialog(request, dialog => push({ type: 'dialog', dialog }));
}

const saver = createSaver(
  () => store.save(),
  error => {
    appendLog(store.folder, forLog(`Could not save: ${error.message}`));
    // It can fail while the window is away. Not one to bring back once a quit is under way.
    if (!web && !quitting) reveal();
    void ask({
      id: randomUUID(),
      kind: 'error',
      buttons: ['OK'],
      message: 'Arkride cannot save its data',
      detail: `${error.message}\n\nIt keeps trying. Changes made since the last save are lost if it has not succeeded when you quit.`,
    });
  },
);

function changed() {
  saver.save();
  push({ type: 'app', app: fullSnapshot() });
  orbit?.refresh();
}

function webui(): OpenWebUI | null {
  const settings = store.data.settings.webui;
  const key = store.webuiKey;
  return settings.url && settings.model && key ? new OpenWebUI(settings, key) : null;
}

const host: SessionHost = {
  get folder() {
    return store.folder;
  },
  get omp() {
    return findOmp(store.data.settings.ompPath);
  },
  get settings() {
    return store.data.settings;
  },
  get webui() {
    return webui();
  },
  isolatedIds(cwd) {
    if (!desktopIsolatedEnabled || changingProfile) return [];
    return listIsolated([{ id: 'current', name: '', path: cwd }])
      .filter(entry => entry.projectId === 'current')
      .map(entry => entry.id);
  },
  quota: () => refreshQuotaAgain(),
  pet: (live, agent, signal) => companion?.events?.observe(live, agent, signal),
  push(id, state, agents) {
    push({ type: 'session', id, state, agents });
    if (!privateSession(id)) orbit?.push(id, state, agents.main);
    publishUpdate(); // Work and queued messages show up here.
    background?.refresh();
    // A settled session or a finished worker shows up here as an agent that is no longer at work.
    if (Object.values(agents).some(({ meta }) => meta && meta.status !== 'running' && meta.status !== 'waiting')) {
      quotaSoon ??= setTimeout(() => {
        quotaSoon = undefined;
        refreshQuotaAgain();
      }, QUOTA_AFTER_WORK_MS);
    }
  },
  browserTool: web ? undefined : (args, signal) => browser.tool(args, signal),
  changed,
  mcpChanged,
  mergeTool: (live, args) => mergeTool(live, args),
  async isolate({ record }) {
    record.workspace = await workspaces.create(projectOf(record.projectId), record.id);
    // What was read of an earlier copy says nothing about this one.
    changedCopies.delete(record.id);
    store.save();
    changed();
  },
  filesChanged: ({ record }) => void readChanges(record.id),
  commands(session, commands) {
    const project = store.data.projects.find(entry => entry.id === session.record.projectId);
    if (!project) return;
    commandLists.set(project.path, Promise.resolve(commands));
    push({ type: 'commands', projectId: project.id, commands });
  },
  attention(session, text, kind) {
    if (web || window?.isFocused()) return;
    if (kind === 'completion' && background?.hidden && !work().length) {
      tray?.notify('Arkride', 'All work is finished', reveal);
      return;
    }
    tray?.notify(session.record.title || 'Arkride', text, () => {
      reveal();
      push({ type: 'focus', sessionId: session.record.id });
    });
  },
};

/** The sessions whose copy holds something to finalize, as last read. */
const changedCopies = new Set<string>();
/** The copies being read; true when asked again meanwhile. */
const reading = new Map<string, boolean>();

/** Reads whether the session's copy has something to finalize, for the mark in the session list. */
async function readChanges(sessionId: string) {
  if (reading.has(sessionId)) return void reading.set(sessionId, true);
  do {
    reading.set(sessionId, false);
    const record = store.data.sessions.find(entry => entry.id === sessionId);
    const project = store.data.projects.find(entry => entry.id === record?.projectId);
    if (!record?.workspace || !project) break;
    // A copy that cannot be read keeps the mark it had.
    const has = await workspaces.hasChanges(project, sessionId, record.workspace).catch(() => undefined);
    if (has !== undefined) markChanges(sessionId, has);
  } while (reading.get(sessionId));
  reading.delete(sessionId);
}

function markChanges(sessionId: string, has: boolean) {
  if (has === changedCopies.has(sessionId)) return;
  if (has) changedCopies.add(sessionId);
  else changedCopies.delete(sessionId);
  push({ type: 'app', app: fullSnapshot() });
}

function projectOf(id: string) {
  const project = store.data.projects.find(entry => entry.id === id);
  if (!project) throw new Error('This project no longer exists');
  return project;
}

function recordOf(sessionId: string) {
  const record = store.data.sessions.find(entry => entry.id === sessionId);
  if (!record) throw new Error('This session no longer exists');
  return record;
}

/** The folder the session works in: where its relative paths start. */
function sessionProject(sessionId: string) {
  const record = recordOf(sessionId);
  const { path } = projectOf(record.projectId);
  return record.workspace?.cwd ?? path;
}

function mcpFiles(projectId: string | null): McpFiles {
  const project = store.data.projects.find(entry => entry.id === projectId);
  if (projectId && !project) throw new Error('This project no longer exists');
  return { user: userMcpFile(), project: project && projectMcpFile(project.path) };
}

/** MCP servers may offer slash commands, and a running omp has to restart to see the change. */
function mcpChanged() {
  commandLists.clear();
  for (const entry of sessions.values()) entry.reload();
}

function requireNativeModel({ model }: Pick<ModelChoice, 'model'>) {
  if (typeof model !== 'string' || isPrivateModel(model)) throw new Error('Private models require an isolated desktop session role.');
}

function onlyFields(value: object, fields: string[]) {
  if (Object.keys(value).some(key => !fields.includes(key))) throw new Error('Unexpected configuration field.');
}

function checkIsolated(projectId: string, assignment: Assignment, desktop: boolean, command = false) {
  const { planner, workers, routing } = assignment;
  if (routing) onlyFields(routing, ['fallbackModels', 'preferredAccounts', 'disabledAccounts']);
  routing?.fallbackModels.forEach(choice => {
    onlyFields(choice, ['model', 'thinking']);
    requireNativeModel(choice);
  });
  for (const provider of [...Object.keys(routing?.preferredAccounts ?? {}), ...Object.keys(routing?.disabledAccounts ?? {})]) requireNativeModel({ model: provider });
  const checkRole = (choice: ModelChoice) => {
    onlyFields(choice, ['model', 'thinking']);
    const id = isolatedId(choice.model);
    if (!id || choice.thinking !== '') return requireNativeModel(choice);
    if (!desktop) throw new Error('Use the desktop composer for isolated tasks.');
    resolveIsolated(id, projectOf(projectId).path);
  };
  checkRole(planner);
  workers.forEach(checkRole);
  if (!command && !hasIsolated(assignment)) return;
  if (!desktop) throw new Error('Use the desktop composer for isolated tasks.');
  if (changingProfile) throw new Error('Wait for the profile update to finish.');
  if (assignment.isolated) throw new Error('Private models cannot work in a project copy or merge session.');
  if (command && !listIsolated([projectOf(projectId)]).some(entry => entry.projectId === projectId)) throw new Error('No isolated profile is approved for this project.');
}

/** Only trusted desktop IPC can run or configure the isolated profile. */
function interactiveHandlers(local: boolean) {
  const desktopIsolated = local && desktopIsolatedEnabled;

  function interactiveRecord(id: string) {
    const record = recordOf(id);
    if (!desktopIsolated) requirePublic(id);
    return record;
  }

  function mcp(projectId: string | null, providerId: string | undefined, edit?: { scope: McpScope; apply(files: McpFiles): void }) {
    let files: McpFiles;
    if (providerId === undefined) files = mcpFiles(projectId);
    else {
      if (!desktopIsolated || changingProfile || projectId !== null || typeof providerId !== 'string') throw new Error('Invalid isolated MCP scope.');
      const profile = listIsolated(store.data.projects).find(entry => entry.id === providerId);
      if (!profile) throw new Error('This isolated profile is unavailable.');
      const { agent } = resolveIsolated(providerId, projectOf(profile.projectId).path);
      files = { user: join(agent, 'mcp.json'), isolated: true };
    }
    let effect: string | undefined;
    if (edit) {
      if (edit.scope !== 'user' && (files.isolated || edit.scope !== 'project')) throw new Error('Invalid MCP scope.');
      requireIdleTools();
      edit.apply(files);
      if (!files.isolated) mcpChanged();
      effect = files.isolated ? 'Applies to the next isolated task.' : "Applies from each session's next message; a session that is still working picks it up once it finishes.";
    }
    return { servers: listMcp(files), ...(effect && { effect }) };
  }

  return {
    async createSession(projectId: string, assignment: Assignment, prompt: string, images: ImageAttachment[]) {
      if (isolatedCommand.test(prompt.trimStart())) checkIsolated(projectId, assignment, desktopIsolated, true);
      return addSession(
        projectId,
        assignment,
        images,
        () => {
          // Remember permissions, but keep this session's models and routing out of Settings.
          store.data.settings.defaults.approval = assignment.approval;
          return { title: '', prompt };
        },
        desktopIsolated,
      );
    },
    assign(id: string, planner: ModelChoice, workers: ModelChoice[], workersOff?: boolean, routing?: SessionRouting) {
      const record = interactiveRecord(id);
      checkIsolated(
        record.projectId,
        { planner, workers, routing: routing ?? record.routing, approval: record.approval, isolated: !!(record.isolated || record.workspace || record.merge) },
        desktopIsolated,
      );
      if (hasIsolated({ planner, workers })) record.desktopOnly = true;
      return session(id).assign(planner, workers, workersOff, routing);
    },
    async switchWorkerModel(id: string, workerId: string, model: string) {
      requireNativeModel({ model });
      interactiveRecord(id);
      const { models } = await handlers.models(true);
      const accounts = await handlers.quota();
      // The assignment may have changed or a merge begun during the reads.
      interactiveRecord(id);
      return session(unmerging(id)).switchWorkerModel(workerId, model, models, accounts);
    },
    messageWorker(id: string, workerId: string, text: string, images: ImageAttachment[], queue: boolean) {
      const record = interactiveRecord(id);
      checkIsolated(record.projectId, record, desktopIsolated);
      const live = session(unmerging(id));
      live.takeOver();
      return live.messageWorker(workerId, text, images, queue);
    },
    answer(id: string, requestId: string, answer: UiAnswer) {
      interactiveRecord(id);
      return session(id).answer(requestId, answer);
    },
    decide(id: string, workerId: string, callId: string, approve: boolean) {
      interactiveRecord(id);
      return session(id).decide(workerId, callId, approve);
    },
    prompt(id: string, text: string, images: ImageAttachment[], queue: boolean) {
      const record = interactiveRecord(id);
      checkIsolated(record.projectId, record, desktopIsolated, isolatedCommand.test(text.trimStart()));
      if (isolatedCommand.test(text.trimStart())) record.desktopOnly = true;
      const live = session(unmerging(id));
      live.takeOver(text);
      return live.prompt(text, images, queue);
    },
    mcpList: (projectId: string | null, providerId?: string) => mcp(projectId, providerId),
    mcpSave(projectId: string | null, server: McpServerInput, providerId?: string) {
      return mcp(projectId, providerId, { scope: server.scope, apply: files => saveMcp(files, server) });
    },
    mcpRemove(projectId: string | null, scope: McpScope, name: string, providerId?: string) {
      return mcp(projectId, providerId, { scope, apply: files => removeMcp(files, scope, name) });
    },
    mcpSetEnabled(projectId: string | null, scope: McpScope, name: string, enabled: boolean, providerId?: string) {
      if (typeof enabled !== 'boolean') throw new Error('Invalid MCP enablement.');
      return mcp(projectId, providerId, { scope, apply: files => setMcpEnabled(files, scope, name, enabled) });
    },
  };
}

function session(id: string): Session {
  let found = sessions.get(id);
  if (!found) {
    const record = store.data.sessions.find(entry => entry.id === id);
    const project = store.data.projects.find(entry => entry.id === record?.projectId);
    if (!record || !project) throw new Error('This session no longer exists');
    found = new Session(record, project.path, host);
    sessions.set(id, found);
  }
  return found;
}

/** A copy that cannot be removed stays on disk; that does not undo what the user asked for. False when it did. */
function removeWorkspace(project: Project, sessionId: string, workspace?: Workspace) {
  cleanupPreviews(sessionId);
  return workspaces.remove(project, sessionId, workspace, store).then(
    () => true,
    (error: Error) => {
      appendLog(store.folder, forLog(`Could not remove the copy of session ${sessionId}: ${error.message}`));
      return false;
    },
  );
}

async function restoreProject(entry: ArchivedProject, path: string, moved: boolean) {
  const { project, sessions: kept } = entry;
  // Restored by another window while this one asked.
  if (!store.data.archived.includes(entry)) return project.id;
  store.data.archived = store.data.archived.filter(other => other !== entry);
  project.path = path;
  store.data.projects.push(project);
  store.data.sessions.push(...kept);
  changed();
  const copies = kept.flatMap(record => record.workspace ?? []);
  if (moved && copies.length) await workspaces.relink(project, copies).catch((error: Error) => appendLog(store.folder, forLog(`Could not reconnect the copies of ${project.name}: ${error.message}`)));
  for (const record of kept) if (record.workspace) void readChanges(record.id);
  return project.id;
}

/** A new copy for a session not stored yet; none is left when the project went away while it was made. */
async function isolate(projectId: string, sessionId: string, from?: { sessionId: string; workspace: Workspace }) {
  const project = projectOf(projectId);
  const workspace = await workspaces.create(project, sessionId, from);
  if (store.data.projects.includes(project)) return workspace;
  await removeWorkspace(project, sessionId, workspace);
  throw new Error('This project no longer exists');
}

/** Only idle sessions can be removed. Ask before changing anything. */
function requireIdle(matches: (entry: { id: string; projectId: string }) => boolean) {
  if (store.data.sessions.some(entry => matches(entry) && (checkpointBusy(entry.id) || sessions.get(entry.id)?.hasWork))) throw new Error('A session is still working');
}

/** `projects`: where to find the dropped sessions' projects, one of which may have just left the list. */
async function dropSessions(matches: (entry: { id: string; projectId: string }) => boolean, projects = store.data.projects) {
  requireIdle(matches);
  const dropped = store.data.sessions.filter(matches);
  for (const { id, projectId, workspace } of dropped) {
    if (workspace?.folder !== workspaces.folderOf(id)) continue;
    try {
      workspaces.markRemoval(projectId, id);
    } catch (error) {
      appendLog(store.folder, forLog(`Could not record removal of session ${id}: ${(error as Error).message}`));
    }
  }
  store.data.sessions = store.data.sessions.filter(entry => !matches(entry));
  changed();
  await Promise.all(
    dropped.map(async record => {
      cleanupPreviews(record.id);
      await sessions.get(record.id)?.delete();
      await dropSessionImages(store.folder, record.id).catch((error: Error) => appendLog(store.folder, forLog(`Could not remove pictures for session ${record.id}: ${error.message}`)));
      // Read now: the copy may have been under construction.
      const { workspace, isolated, projectId } = record;
      const project = (workspace || isolated) && projects.find(entry => entry.id === projectId);
      if (project) await removeWorkspace(project, record.id, workspace);
    }),
  );
  for (const { id } of dropped) sessions.delete(id);
}

/** An isolated session's record, its copy and the project that was copied. */
interface IsolatedSession {
  record: SessionRecord;
  workspace: Workspace;
  project: Project;
}

function isolatedSession(sessionId: string): IsolatedSession {
  const record = recordOf(sessionId);
  const { workspace } = record;
  if (!workspace) throw new Error('This session works in the project folder, not in its own copy');
  return { record, workspace, project: projectOf(record.projectId) };
}

/** The sessions whose files are being merged. */
const merging = new Set<string>();
/** The sessions being finalized, and the projects whose sessions are finalized together. */
const finalizing = new Set<string>();
const finalizingProjects = new Map<string, Set<string>>();

/** `sessionId`, refused while its files are being merged: its agents must not start on them. */
function unmerging(sessionId: string) {
  if (checkpointBusy(sessionId)) throw new Error('A checkpoint is being restored. Try again in a moment.');
  if (merging.has(sessionId)) throw new Error("Arkride is merging this session's files. Try again in a moment.");
  return sessionId;
}

/** Merges an isolated session's files: not while its agents are changing them, and none may start until it is done. */
async function merge<T>(sessionId: string, run: (found: IsolatedSession) => Promise<T>) {
  const found = isolatedSession(unmerging(sessionId));
  if (sessions.get(sessionId)?.hasWork) throw new Error('This session is still working');
  merging.add(sessionId);
  try {
    push({ type: 'app', app: fullSnapshot() });
    return await run(found);
  } finally {
    merging.delete(sessionId);
    push({ type: 'app', app: fullSnapshot() });
    void readChanges(sessionId);
  }
}

/**
 * Deletes the copy of a session whose changes are in the project, once `check` confirms it holds nothing else. The
 * record lets go of it first: after a crash it must not point at a half-deleted copy, whose missing files would be
 * applied to the project as deletions.
 */
async function removeCopy({ record, project, workspace }: IsolatedSession, check: () => Promise<void>, note: string, markdown?: true) {
  const { id, merge: plan } = record;
  // Nothing of the session may hold the copy open or write to it.
  await sessions.get(id)?.close();
  await check();
  const { finalized } = record;
  record.workspace = undefined;
  record.merge = undefined;
  record.finalized = true;
  try {
    store.save();
  } catch (error) {
    record.finalized = finalized;
    record.workspace = workspace;
    record.merge = plan;
    throw new Error(`The changes were applied to the project, but Arkride could not save, so the copy was kept: ${(error as Error).message}`, { cause: error });
  }
  // Queue deletion before unlocking. Workspaces serializes it ahead of any new copy at this path.
  void removeWorkspace(project, id, workspace).then(removed => {
    if (!removed && store.data.sessions.includes(record)) session(id).note(`The old copy at ${workspace.folder} is still in use. Arkride will retry cleanup later.`);
  });
  if (!store.data.sessions.includes(record)) return;
  const live = session(id);
  live.refreshGit();
  live.note(note, markdown);
}

const titleOf = ({ title }: SessionRecord) => title || 'New session';

/** The sources of a merge session whose result is in the project: `confirmed` are done, the others keep their copies. */
function removeMerged(record: SessionRecord, confirmed: string[]) {
  return finalizeMerged(record.merge!, confirmed, {
    titleOf: id => {
      const source = store.data.sessions.find(entry => entry.id === id);
      return source?.workspace && titleOf(source);
    },
    finalize: (id, revision) =>
      merge(id, async found => {
        await removeCopy(
          found,
          async () => {
            if (!(await workspaces.holds(found.workspace, revision))) throw new Error('it changed after it was taken');
          },
          `Finalized by “${titleOf(record)}”: the merged result is in the project folder.`,
        );
        found.record.mergedInto = record.id;
        changed();
      }),
  });
}

/** The name of the model the session's orchestrator is on, or '' when not known. */
async function modelName(sessionId: string) {
  const id = sessions.get(sessionId)?.model;
  if (!id) return '';
  const listed = await models?.catch(() => undefined);
  return listed?.models.find(entry => entry.id === id)?.name ?? id;
}

/** Files the session's agent has to resolve before the session can be finalized. */
type Blocking = Exclude<Applied, { status: 'applied' }>;

/** One try at finalizing: merges the copy into the project and removes it, unless files block that. */
function finalizeStep(sessionId: string, reviewed: string[], revision?: string, confirmed: string[] = []): Promise<Blocking | undefined> {
  return merge(sessionId, async found => {
    const { project, workspace, record } = found;
    requireReview([record], reviewed);
    if (record.merge) {
      const sources = record.merge.sources;
      requireReview(
        store.data.sessions.filter(entry => sources.includes(entry.id)),
        reviewed,
      );
    }
    let applied = await workspaces.apply(project, sessionId, workspace, revision);
    if (applied.status === 'conflicts') {
      const conflicts = await workspaces.update(project, sessionId, workspace);
      sessions.get(sessionId)?.refreshGit();
      if (conflicts.length) {
        companion?.events?.observe(session(sessionId), 'main', 'conflict');
        return { status: 'conflicts', files: conflicts };
      }
      applied = await workspaces.apply(project, sessionId, workspace);
      if (applied.status === 'conflicts') throw new Error(`Nothing was changed: the project keeps changing ${applied.files.join(', ')}. Finalize again.`);
    }
    if (applied.status !== 'applied') return applied;
    // The project folder changed under the sessions that work in it.
    for (const live of sessions.values()) if (live.record.projectId === project.id && !live.record.workspace) live.refreshGit();
    // Before the copy goes, which closes the session.
    const note = found.record.merge ? finalizedNote(await removeMerged(found.record, confirmed), await modelName(sessionId)) : finalizedNote();
    await removeCopy(
      found,
      async () => {
        const late = await workspaces.changedPaths(sessionId, workspace);
        if (late.length) throw new Error(`The changes so far were applied to the project, but the copy was written to since: ${late.join(', ')}. It was kept. Finalize again.`);
      },
      note,
      true,
    );
  });
}

/** Has the session's agent resolve what blocks, then tries again, until the session is finalized. */
async function resolveAndFinalize(sessionId: string, blocking: Blocking, reviewed: string[], confirmed?: string[]) {
  for (;;) {
    await session(sessionId).runToEnd(conflictPrompt(blocking.files));
    const next = await finalizeStep(sessionId, reviewed, undefined, confirmed);
    if (!next) return;
    // Conflicts anew come of the project having moved on; markers left over would only be asked about forever.
    if (next.status === 'unresolved') throw new Error(`Conflict markers are still in ${next.files.join(', ')}.`);
    blocking = next;
  }
}

const notFinalized = (sessionId: string, error: Error) => {
  if (store.data.sessions.some(entry => entry.id === sessionId)) session(sessionId).report(new Error(`Not finalized: ${error.message}`));
};

/**
 * Starts finalizing a session, and resolves once the first try is over. When its agent has files to resolve first,
 * `done` settles when finalizing really ended; a failure by then is shown in the session.
 */
async function startFinalize(sessionId: string, reviewed: string[], revision?: string, confirmed?: string[]): Promise<{ done?: Promise<void> }> {
  if (finalizing.has(sessionId)) throw new Error('This session is already being finalized');
  const reserved = reservationOf(sessionId);
  if (reserved) throw new Error(reserved);
  finalizing.add(sessionId);
  changed();
  const end = () => {
    finalizing.delete(sessionId);
    changed();
  };
  let blocking: Blocking | undefined;
  try {
    blocking = await finalizeStep(sessionId, reviewed, revision, confirmed);
  } catch (error) {
    end();
    throw error;
  }
  if (!blocking) {
    end();
    return {};
  }
  const done = resolveAndFinalize(sessionId, blocking, reviewed, confirmed)
    .catch((error: Error) => {
      notFinalized(sessionId, error);
      throw error;
    })
    .finally(end);
  return { done };
}

/** Why `sessionId` must not be finalized now, while a merge session works on it. */
function reservationOf(sessionId: string) {
  const by = reservedBy(store.data.sessions, sessionId);
  return by && `“${titleOf(recordOf(sessionId))}” is being merged by “${titleOf(by)}”. Finalize or remove that session first.`;
}

/** Why a merge session cannot be given this session. */
function unmergeable(projectId: string, id: string) {
  const record = store.data.sessions.find(entry => entry.id === id);
  if (record?.projectId !== projectId || !record.workspace) return 'One of them has no isolated copy any more.';
  const why = sessions.get(id)?.hasWork
    ? 'is working'
    : finalizing.has(id)
      ? 'is being finalized'
      : reservedBy(store.data.sessions, id)
        ? 'is being merged already'
        : record.merge && 'is a merge session';
  return why && `“${titleOf(record)}” ${why}.`;
}

/** Those of `ids` that a merge session can be given, oldest first; it takes two to merge. */
function mergeable(projectId: string, ids: string[]) {
  const reasons = new Map(ids.map(id => [id, unmergeable(projectId, id)]));
  const ready = store.data.sessions.filter(entry => reasons.has(entry.id) && !reasons.get(entry.id)).sort((a, b) => a.updatedAt - b.updatedAt);
  if (ready.length < 2) throw new Error(['Merging needs at least two sessions.', ...new Set(reasons.values())].filter(Boolean).join(' '));
  return ready;
}

/**
 * Those of `ids` that a merge session has something to take from. A finalized session has a copy again after its next
 * message, with nothing in it unless that changed files.
 */
async function changedSessions(projectId: string, ids: string[]) {
  const ready = mergeable(projectId, ids);
  const changed: string[] = [];
  // A few at a time: each runs git over a whole copy.
  for (let start = 0; start < ready.length; start += 8) {
    const found = await Promise.all(
      // One whose copy cannot be read stays in: the merge session's `list` says what is wrong with it.
      ready.slice(start, start + 8).map(async ({ id, workspace }) => ((await workspaces.changedPaths(id, workspace!).catch(() => undefined))?.length === 0 ? undefined : id)),
    );
    changed.push(...found.filter(id => id !== undefined));
  }
  if (changed.length < 2) throw new Error('Merging needs at least two sessions with changes to finalize. Finalize them one by one instead.');
  return changed;
}

/** Stores a new session, in its own copy when `isolated`. `admit` runs once the copy is made and says what to send it. */
async function addSession(projectId: string, assignment: Assignment, images: ImageAttachment[], admit: () => Pick<SessionRecord, 'title' | 'merge'> & { prompt: string }, desktopIsolated = false) {
  checkIsolated(projectId, assignment, desktopIsolated);
  const id = randomUUID();
  const project = projectOf(projectId);
  const { isolated } = assignment;
  if (!isolated && store.data.sessions.some(entry => entry.projectId === projectId && !entry.workspace && checkpointBusy(entry.id))) throw new Error('A project checkpoint is in progress.');
  const { planner, workers, workersOff, routing, approval } = dropWebuiModels({ ...assignment, routing: assignment.routing ?? snapshotRouting(store.data.settings) });
  const workspace = isolated ? await isolate(projectId, id) : undefined;
  let admitted: ReturnType<typeof admit>;
  try {
    admitted = admit();
  } catch (error) {
    if (workspace) await removeWorkspace(project, id, workspace);
    throw error;
  }
  const { prompt, ...named } = admitted;
  store.data.sessions.push({
    id,
    projectId,
    updatedAt: Date.now(),
    planner,
    workers,
    workersOff,
    routing,
    approval,
    isolated,
    workspace,
    desktopOnly: hasIsolated(assignment) || isolatedCommand.test(prompt.trimStart()),
    assistants: [],
    ...named,
  });
  const created = session(id);
  void created.prompt(prompt, images).catch(error => created.report(error));
  return id;
}

/** `list`, `take` and `finish` of a merge session. */
async function mergeTool({ record }: Session, { action, session: sourceId, merged, title }: MergeToolArgs): Promise<string> {
  const { id, workspace, merge: plan, projectId } = record;
  if (!plan || !workspace) throw new Error('This session is not merging any sessions');
  const name = title?.trim().split('\n', 1)[0]!.slice(0, 80);
  if (name) {
    record.title = name;
    changed();
  } else if (action === 'finish') {
    throw new Error('`finish` needs `title`, a short name for what the combined changes do');
  }
  const project = projectOf(projectId);
  const source = (entry: string) => store.data.sessions.find(other => other.id === entry);
  const busy = (entry: string) => !!sessions.get(entry)?.hasWork || finalizing.has(entry) || merging.has(entry);

  if (action === 'list') {
    const describe = async (entry: string) => {
      const found = source(entry);
      if (!found?.workspace) return { id: entry, title: found && titleOf(found), state: 'gone' };
      const about = {
        id: entry,
        title: titleOf(found),
        summary: found.summary,
        openItems: found.openItems?.filter(item => !item.deferred).map(({ kind, text }) => ({ kind, text })),
        transcript: found.sessionFile,
      };
      try {
        const { revision, files, conflicts, unresolved } = await workspaces.review(project, entry, found.workspace);
        const taken = plan.taken[entry];
        const state = busy(entry) ? 'working' : !taken ? 'ready' : taken === revision ? 'taken' : 'changed since taken';
        return {
          ...about,
          state,
          base: `refs/arkride/${entry}`,
          tree: revision,
          files: files.map(({ path, status, added, removed }) => ({ path, status, added, removed })),
          conflictsWithProject: conflicts,
          ...(unresolved.length && { conflictMarkersIn: unresolved }),
        };
      } catch (error) {
        return { ...about, error: (error as Error).message };
      }
    };
    const listed = [];
    // A few at a time: each runs git over a whole copy.
    for (let start = 0; start < plan.sources.length; start += 8) listed.push(...(await Promise.all(plan.sources.slice(start, start + 8).map(describe))));
    return JSON.stringify(listed, null, 1);
  }

  if (action === 'take') {
    if (!sourceId || !plan.sources.includes(sourceId)) throw new Error('`session` must be the id of one of the listed sessions');
    if (!source(sourceId)?.workspace) throw new Error('That session is gone or has no copy any more');
    if (busy(sourceId)) throw new Error('That session is working or being finalized. Try again later.');
    const previous = plan.taken[sourceId];
    const { revision, conflicts, changed } = await merge(sourceId, found => workspaces.take(project, { id: sourceId, workspace: found.workspace }, { id, workspace }, previous));
    plan.taken[sourceId] = revision;
    store.save();
    const since = changed.length
      ? ` Since you last took it, that session changed: ${changed.join(', ')}. The merge does not remove what it has undone since then: compare each with \`git diff ${previous} ${revision} -- ':(top)<path>'\` and take out of your copy what it no longer has.`
      : '';
    if (!conflicts.length) return `Merged cleanly into your copy.${since}`;
    companion?.events?.observe(session(id), 'main', 'conflict');
    return `Merged into your copy, with conflicts in (paths from the repository root): ${conflicts.join(', ')}. Conflict markers are now in them: above \`=======\` is your copy, below it the session's. Resolve them keeping the intent of both, before taking another session. A file without markers was not combined (binary, or deleted on one side) and holds one side whole; the session's version is \`git show ${revision}:<path>\`.${since}`;
  }

  if (action !== 'finish') throw new Error(`Unknown action ${String(action)}`);
  // Before anything is awaited: the user may step in during the checks.
  const interruptions = session(id).interruptions;
  if (finalizing.has(id)) throw new Error('Arkride is already finalizing this session');
  if (!Array.isArray(merged)) throw new Error('`finish` needs `merged`, the ids of the sessions whose work is in your copy');
  if (!merged.length && Object.keys(plan.taken).length) {
    throw new Error('`merged` is empty, but you took sessions: list those whose work is in your copy, because the others keep theirs. If the result is not good, do not call `finish`.');
  }
  for (const entry of merged) {
    const revision = plan.taken[entry];
    if (!revision) throw new Error(`${entry} was not taken`);
    const found = source(entry)?.workspace;
    if (found && !(await workspaces.holds(found, revision))) throw new Error(`${entry} changed since it was taken. Take it again.`);
  }
  const { unresolved } = await workspaces.review(project, id, workspace);
  if (unresolved.length) throw new Error(`Resolve the conflict markers in ${unresolved.join(', ')} first.`);
  const failed = (error: Error) => notFinalized(id, error);
  // Not awaited: this answer is part of the run being waited for.
  void session(id)
    .confirmMerge(merged, interruptions)
    ?.then(async confirmed => {
      // A failure once its agent is at work is shown by then.
      const { done } = await startFinalize(id, plan.reviewed ?? [], undefined, confirmed);
      done?.catch(() => {});
    })
    .catch(failed);
  return 'Arkride finalizes once this run has ended. A user message before then cancels this: handle it, then call `finish` again. Otherwise end now, with your final reply.';
}

/** The project's other isolated sessions that changed some of `files`, asked 8 at a time. */
async function overlapsWith({ id, projectId, merge: plan }: SessionRecord, files: WorkspaceFile[]) {
  const overlaps: WorkspaceReview['overlaps'] = [];
  if (!files.length) return overlaps;
  const own = new Set(files.map(file => file.path));
  const others = store.data.sessions.filter(entry => entry.projectId === projectId && entry.id !== id && entry.workspace && !plan?.sources.includes(entry.id));
  for (let start = 0; start < others.length; start += 8) {
    const found = await Promise.all(
      others.slice(start, start + 8).map(async ({ id: sessionId, title, workspace }) => {
        // One whose copy cannot be read must not hide the review.
        const paths = await workspaces.changedPaths(sessionId, workspace!).catch(() => []);
        return { sessionId, title, files: paths.filter(path => own.has(path)) };
      }),
    );
    overlaps.push(...found.filter(entry => entry.files.length));
  }
  return overlaps;
}

// Searching and reading costs must not open old sessions, start git watchers or reconnect assistants.
async function historyAgents(record: SessionRecord, file: string) {
  const history = await loadHistory(file);
  return history.agents.map(({ meta, transcript }) => ({ meta, items: transcript.items, reports: meta.id === 'main' ? record.reports : undefined }));
}
const savedAgents = new WeakMap<SessionRecord, { file: string; agents: AgentSnapshot[] }>();
const dispatcher = new Dispatch({
  get folder() {
    return store.folder;
  },
  app: snapshot,
  busy(id) {
    return !!sessions.get(id)?.hasWork || finalizing.has(id) || merging.has(id) || checkpointBusy(id);
  },
  live: id => (privateSession(id) ? undefined : sessions.get(id)?.agents),
  async inspect(id) {
    const live = sessions.get(id);
    requirePublic(id);
    const record = recordOf(id);
    const file = record.sessionFile;
    const agentsNow = live?.agents;
    if (agentsNow && (live?.hasWork || agentsNow[0]?.items.length || !file)) {
      savedAgents.delete(record);
      return agentsNow;
    }
    if (!file || !existsSync(file)) return [];
    const cached = savedAgents.get(record);
    if (cached?.file === file) return cached.agents;
    const agents = (await historyAgents(record, file)).map(agent => {
      const last = agent.meta.id === 'main' && lastAnswer(agent);
      return { meta: agent.meta, items: last ? [last] : [] };
    });
    savedAgents.set(record, { file, agents });
    return agents;
  },
  launch(projectId, assignment, prompt, admit) {
    if (isolatedCommand.test(prompt.trimStart())) return Promise.reject(new Error('Send /isolated directly from the main composer.'));
    return addSession(projectId, assignment, [], () => {
      if (quitting || updating) throw new Error('Arkride is shutting down or updating');
      admit();
      return { title: '', prompt };
    });
  },
});
let dispatchTimer: NodeJS.Timeout | undefined;
const missionHost: MissionHost = {
  get folder() {
    return store.folder;
  },
  app: snapshot,
  snapshot(id) {
    requirePublic(id);
    return session(id).snapshot();
  },
  async history(id) {
    requirePublic(id);
    const record = recordOf(id);
    const live = sessions.get(id);
    const agents = live?.agents;
    const file = record.sessionFile ?? record.forkFrom;
    if (agents && (live?.hasWork || agents.some(agent => agent.items.length))) return agents.map(agent => ({ ...agent, reports: agent.meta.id === 'main' ? record.reports : undefined }));
    return file && existsSync(file) ? historyAgents(record, file) : [];
  },
  cwd(id) {
    requirePublic(id);
    return sessionProject(id);
  },
  start: dispatcher.handlers.missionStart,
};

const storageReady = Promise.withResolvers<void>();

const handlers = {
  ...workspaceTools(missionHost),
  ...boardTools(missionHost),
  ...dispatcher.handlers,
  ...storageHandlers({
    ready: storageReady.promise,
    async measure() {
      return measureStorage(store.folder, await workspaces.eligibleSnapshots(store), await tempUsage());
    },
    cleanTemporary: () => cleanStaleTemp(),
    cleanSnapshots: () => workspaces.cleanSnapshots(store),
  }),
  projectPerformance(projectId: string) {
    projectOf(projectId);
    const files: string[] = [];
    for (const record of store.data.sessions) {
      if (!record.desktopOnly && !hasIsolated(record) && record.projectId === projectId && record.sessionFile) files.push(record.sessionFile);
    }
    return readPerformance(files, Date.now());
  },
  snapshot,
  quota: () => (quotaReadAt ? Promise.resolve(quota) : refreshQuota()),
  updateState,
  /** Quits into the newer build, building it first if the code changed; rejects, with the app still running, when that cannot be done. */
  async applyUpdate() {
    const { app } = desktop();
    if (updating) return;
    updating = true;
    // What the user agreed to stop.
    const agreed = new Set([...sessions.values()].filter(entry => entry.hasWork));
    try {
      let target = newerBuild(BUILD, MODE);
      if (await codeChanged(BUILD, MODE)) {
        building = true;
        await rebuild(BUILD!.repo!);
        building = false;
        target = BUILD;
      }
      if (!target) throw new Error('There is no newer build to switch to');
      if (startedWork(sessions.values(), agreed).length) throw new Error('Work started while the update was built, so it was not installed. Click Update again to switch anyway.');
      await installUpdate(
        target,
        MODE,
        () => Promise.all([...sessions.values()].map(entry => entry.stop())),
        () => app.relaunch(),
      );
    } catch (error) {
      updating = building = false;
      void checkForUpdate();
      throw error;
    }
    app.quit();
  },
  toolUpdates(projectId: string | null, ids: string[] | null) {
    const cwd = projectId === null ? store.folder : projectOf(projectId).path;
    return toolUpdates(host.omp, cwd, mcpFiles(projectId), ids, mcpChanged);
  },
  ...interactiveHandlers(false),
  readImage(sessionId: string, path: string, key?: string) {
    return readSessionImage(store.folder, sessionId, path, sessionProject(sessionId), key);
  },
  async openLocalPath(sessionId: string, href: string): Promise<void> {
    if (web) throw new Error(`Open this path on the server: ${href}`);
    await openLocalPath(href, sessionProject(sessionId), desktop().shell);
  },
  models(refresh: boolean) {
    if (refresh) models = null;
    models ??= listModels(host.omp, store.folder, MODEL_DATES)
      .then(list => ({ models: list.models.filter(model => !isPrivateModel(model.id) && !isPrivateModel(model.provider)) }))
      .catch(error => {
        models = null;
        throw error;
      });
    return models;
  },
  commands(projectId: string) {
    const project = projectOf(projectId);
    let list = commandLists.get(project.path);
    if (!list) {
      list = listCommands(host.omp, project.path).catch(error => {
        commandLists.delete(project.path);
        throw error;
      });
      commandLists.set(project.path, list);
    }
    return list;
  },
  async addProject(folder?: string) {
    let path;
    if (web) path = await projectFolder(process.env.ARKRIDE_PROJECTS || '/projects', folder);
    else {
      reveal();
      const picked = await desktop().dialog.showOpenDialog(window!, { title: 'Add a project folder', properties: ['openDirectory'] });
      path = picked.filePaths[0];
    }
    if (!path) return null;
    const known = store.data.projects.find(project => project.path === path);
    if (known) return known.id;
    const found = findArchived(store.data.archived, path);
    if (found) {
      // The same name elsewhere may be another project altogether.
      const count = found.entry.sessions.length;
      const choice = found.moved
        ? await ask({
            id: randomUUID(),
            message: `Restore the archived project “${found.entry.project.name}”?`,
            detail: `It was at ${found.entry.project.path}. Its ${count} ${count === 1 ? 'session' : 'sessions'} would now work in ${path}.`,
            buttons: ['Restore', 'Add as new', 'Cancel'],
            cancelId: 2,
          })
        : 0;
      if (choice === 2) return null;
      if (choice === 0) return restoreProject(found.entry, path, found.moved);
    }
    const id = randomUUID();
    store.data.projects.push({ id, name: basename(path) || path, path });
    changed();
    return id;
  },
  /** Takes the project and its sessions out of the list, keeping all of them, copies included, to be restored. */
  async archiveProject(id: string) {
    const project = projectOf(id);
    const kept = store.data.sessions.filter(entry => entry.projectId === id);
    if (finalizingProjects.has(id) || kept.some(entry => finalizing.has(entry.id) || merging.has(entry.id) || checkpointBusy(entry.id))) {
      throw new Error(`${project.name} is being finalized. Archive it once that is done.`);
    }
    dispatcher.leaveProject(id, false);
    store.data.projects = store.data.projects.filter(entry => entry !== project);
    store.data.sessions = store.data.sessions.filter(entry => entry.projectId !== id);
    store.data.archived.push({ project, sessions: kept });
    // Let go of at once: a restore must start them anew.
    const live = kept.flatMap(({ id }) => sessions.get(id) ?? []);
    for (const { id } of kept) {
      cleanupPreviews(id);
      sessions.delete(id);
    }
    changed();
    await Promise.all(live.map(entry => entry.delete()));
  },
  /** Forgets the project and its sessions; the folder and omp's transcripts stay on disk. */
  async removeProject(id: string) {
    const { projects } = store.data;
    const project = projects.find(entry => entry.id === id);
    requireIdle(entry => entry.projectId === id);
    if (project) dispatcher.leaveProject(id, true);
    store.data.projects = projects.filter(entry => entry !== project);
    await dropSessions(entry => entry.projectId === id, projects);
    if (project) await workspaces.forget(project, store).catch((error: Error) => appendLog(store.folder, forLog(`Could not delete the copies of ${project.name}: ${error.message}`)));
  },
  async openProject(id: string) {
    const project = store.data.projects.find(entry => entry.id === id);
    if (project) await desktop().shell.openPath(project.path);
  },
  async mergeSession(projectId: string, sessionIds: string[], reviewed: string[] = []) {
    projectOf(projectId);
    requireReview(mergeable(projectId, sessionIds), reviewed);
    if (finalizingProjects.has(projectId)) throw new Error("This project's sessions are already being finalized");
    // Until the session is stored, this is what keeps a second run off its sources.
    finalizingProjects.set(projectId, new Set(sessionIds));
    changed();
    try {
      const chosen = await changedSessions(projectId, sessionIds);
      finalizingProjects.set(projectId, new Set(chosen));
      const { defaults, mergeModel } = store.data.settings;
      const assignment = { ...defaults, isolated: true, planner: mergeModel?.model ? mergeModel : defaults.planner };
      return await addSession(projectId, assignment, [], () => {
        const admitted = mergeable(projectId, chosen);
        requireReview(admitted, reviewed);
        const prompt = `Combine the work of these sessions and finalize them together:\n${admitted.map(entry => `- ${titleOf(entry)}`).join('\n')}`;
        return { title: `Merge ${admitted.length} sessions`, merge: { sources: admitted.map(entry => entry.id), taken: {}, reviewed }, prompt };
      });
    } finally {
      finalizingProjects.delete(projectId);
      changed();
    }
  },
  removeSession: (id: string) => dropSessions(entry => entry.id === id),
  async forkSession(sessionId: string) {
    const source = session(unmerging(sessionId));
    requirePublic(sessionId);
    const record = await source.fork();
    checkIsolated(record.projectId, record, false);
    const { workspace } = source.record;
    if (workspace) record.workspace = await isolate(record.projectId, record.id, { sessionId, workspace });
    store.data.sessions.push(record);
    changed();
    void readChanges(record.id);
    return record.id;
  },
  async workspaceReview(sessionId: string): Promise<WorkspaceReview> {
    const { record, project, workspace } = isolatedSession(sessionId);
    const review = await workspaces.review(project, sessionId, workspace);
    // Also what was edited by hand.
    markChanges(sessionId, review.files.length > 0);
    return { ...review, overlaps: await overlapsWith(record, review.files) };
  },
  async workspaceDiff(sessionId: string, path: string) {
    const { project, workspace } = isolatedSession(sessionId);
    return workspaces.diff(project, sessionId, workspace, path);
  },
  /** Merges the reviewed state into the project and deletes the copy; `resolving` while the agent has to help first. */
  async workspaceFinalize(sessionId: string, revision: string, reviewed: string[] = []): Promise<'finalized' | 'resolving'> {
    const { done } = await startFinalize(sessionId, reviewed, revision);
    if (!done) return 'finalized';
    done.catch(() => {}); // Shown in the session.
    return 'resolving';
  },
  /** Finalizes the listed sessions of a project one after another: the ones the user was shown, and no others. */
  async projectFinalize(projectId: string, sessionIds: string[], reviewed: string[] = []): Promise<ProjectFinalized> {
    const project = projectOf(projectId);
    const entries = store.data.sessions.filter(entry => entry.projectId === projectId && sessionIds.includes(entry.id));
    requireReview(entries, reviewed);
    if (finalizingProjects.has(projectId)) throw new Error("This project's sessions are already being finalized");
    finalizingProjects.set(projectId, new Set(sessionIds));
    changed();
    try {
      return await finalizeInTurn(entries, {
        blocked: id => {
          const record = store.data.sessions.find(entry => entry.id === id);
          if (!record) return 'it was removed';
          if (finalizing.has(id)) return 'it is already being finalized';
          if (!record.workspace) return 'it has no isolated copy';
          const by = reservedBy(store.data.sessions, id);
          if (by) return `it is being merged by “${titleOf(by)}”`;
          if (sessions.get(id)?.hasWork) return 'it is working';
        },
        finalize: async id => {
          const { done } = await startFinalize(id, reviewed).catch((error: Error) => {
            notFinalized(id, error);
            throw error;
          });
          await done;
        },
        stopped: () => !store.data.projects.includes(project),
      });
    } finally {
      finalizingProjects.delete(projectId);
      changed();
    }
  },
  async workspaceUpdate(sessionId: string) {
    if (finalizing.has(sessionId)) throw new Error('This session is being finalized');
    // The copy is about to change under any run: what one confirmed no longer holds.
    sessions.get(sessionId)?.takeOver();
    const conflicts = await merge(sessionId, ({ project, workspace }) => workspaces.update(project, sessionId, workspace));
    sessions.get(sessionId)?.refreshGit();
    if (conflicts.length) {
      const live = session(sessionId);
      companion?.events?.observe(live, 'main', 'conflict');
      void live.prompt(conflictPrompt(conflicts)).catch(error => live.report(error));
    }
    return conflicts;
  },
  setAdvisor(sessionId: string, on: boolean) {
    if (on && hasIsolated(recordOf(sessionId))) throw new Error('Advisors are unavailable with isolated providers.');
    return session(sessionId).setAdvisor(on);
  },
  async advisorRead(projectId: string) {
    const files = await watchdogFiles(projectOf(projectId).path);
    return { project: readAdvisorFile('project', files.project), user: readAdvisorFile('user', files.user) };
  },
  async advisorSave(projectId: string, file: Pick<AdvisorFile, 'scope' | 'instructions' | 'advisors'>) {
    file.advisors.forEach(requireNativeModel);
    const files = await watchdogFiles(projectOf(projectId).path);
    const saved = saveAdvisorFile(files[file.scope], file);
    for (const entry of sessions.values()) if (file.scope === 'user' || entry.record.projectId === projectId) entry.advisorChanged();
    return saved;
  },
  /** Interactive omp in a terminal window. Only the listed commands: the page cannot have anything else run. */
  openOmp(projectId: string, command: TerminalCommand) {
    if (!TERMINAL_COMMANDS.includes(command)) throw new Error(`omp has no command /${command} for a terminal`);
    if (web) throw new Error(`Run omp in the container terminal and enter /${command} there.`);
    const { script, closeOnExit } = ompCommand(host.omp, command, projectOf(projectId).path, store.folder);
    openTerminal(
      script,
      () => {
        // Anything omp is set up with may have changed.
        models = null;
        mcpChanged();
        refreshQuotaAgain();
        push({ type: 'ompChanged' });
      },
      closeOnExit,
    );
  },
  quit() {
    if (web) throw new Error('Close this tab to leave Arkride running.');
    void confirmQuit();
  },
  openSession: (id: string) => session(id).snapshot(),
  chooseItem(id: string, target: string | { source: string; text: string }, action: 'todo' | 'now' | 'draft') {
    const item = chooseWork(recordOf(unmerging(id)), target, action);
    changed();
    if (action === 'now') return handlers.prompt(id, `Resume and verify this task. Report it by its existing id if it stays unfinished:\n- ${item.id}: ${item.text}`, [], false);
  },
  closeItem(id: string, version: string, resolved: boolean) {
    const record = recordOf(unmerging(id));
    const item = record.openItems?.find(entry => entry.version === version);
    if (!item) throw new Error('The open item changed. Review it again.');
    closeWork(record, item.id);
    changed();
    session(id).note(`${resolved ? 'Marked resolved' : 'Dismissed'} by you: ${item.text}`);
  },
  unqueue: (id: string, workerId: string | null, message: QueuedMessage) => session(id).unqueue(workerId, message),
  abort: (id: string) => session(id).abort(),
  stopWorker: (id: string, workerId: string) => session(id).stopWorker(workerId),
  removeWorker: (id: string, workerId: string) => session(id).removeWorker(workerId),
  /** Ranks this provider's account first for new sessions; `null` leaves the choice to omp again. */
  async preferAccount(provider: string, accountId: string | null) {
    requireNativeModel({ model: provider });
    let identity;
    if (accountId !== null) {
      const { accounts } = await handlers.quota();
      identity = accounts.find(account => account.provider === provider && account.id === accountId)?.identity;
      if (!identity) throw new Error('This account cannot be preferred: omp no longer lists it, or does not tell it apart from another one');
    }
    const preferred = { ...store.data.settings.preferredAccounts };
    if (identity) preferred[provider] = identity;
    else delete preferred[provider];
    store.data.settings = { ...store.data.settings, preferredAccounts: preferred };
    changed();
  },
  /** Changes the account default for new sessions and Apply Settings. omp stays signed in. */
  async setAccountEnabled(provider: string, accountId: string, enabled: boolean) {
    requireNativeModel({ model: provider });
    const off = store.data.settings.disabledAccounts?.[provider] ?? [];
    // An account omp no longer lists is turned back on by its key.
    let key = enabled && off.includes(accountId) ? accountId : undefined;
    if (!key) {
      const { accounts } = await handlers.quota();
      key = accounts.find(account => account.provider === provider && account.id === accountId)?.key;
      if (!key) throw new Error('This account cannot be turned off or on: omp no longer lists it, or does not tell it apart from another one');
    }
    const preferred = { ...store.data.settings.preferredAccounts };
    if (!enabled && preferred[provider]) {
      const { accounts } = await handlers.quota();
      if (accounts.some(account => account.provider === provider && account.key === key && account.identity && selects(preferred[provider]!, account.identity))) delete preferred[provider];
    }
    store.data.settings = { ...store.data.settings, preferredAccounts: preferred, disabledAccounts: toggled(store.data.settings.disabledAccounts, provider, key, enabled) };
    changed();
  },
  setMaxWorkers(maxWorkers: WorkerLimit) {
    if (maxWorkers === store.data.settings.maxWorkers) return;
    store.data.settings = { ...store.data.settings, maxWorkers };
    for (const entry of sessions.values()) entry.reload();
    changed();
  },
  /** An empty key keeps the saved one. */
  async saveSettings(settings: Settings, webuiKey: string) {
    onlyFields(settings.defaults, ['planner', 'workers', 'workersOff', 'approval', 'routing', 'isolated']);
    onlyFields(settings.webui, ['url', 'model', 'toolIds', 'knowledgeIds', 'webSearch', 'approval']);
    for (const choice of [settings.defaults.planner, ...settings.defaults.workers, settings.mergeModel, ...(settings.fallbackModels ?? [])]) {
      if (choice === undefined) continue;
      onlyFields(choice, ['model', 'thinking']);
      requireNativeModel(choice);
    }
    const otherOmp = settings.ompPath !== store.data.settings.ompPath;
    const hadAssistant = webui() !== null;
    if (otherOmp) {
      commandLists.clear();
      models = null;
    }
    delete settings.defaults.routing;
    dropWebuiModels(settings.defaults);
    // Only `preferAccount` and `setAccountEnabled` change these; the page may send settings it read before.
    const { preferredAccounts, disabledAccounts, progressReportMinutes: reportedEvery } = store.data.settings;
    const workerTokenCheck = clampTokenCheck(settings.workerTokenCheck);
    const progressReportMinutes = clampReportMinutes(settings.progressReportMinutes);
    const showProgressBars = settings.showProgressBars !== false;
    const desktopNotifications = settings.desktopNotifications !== false;
    const maxWorkers = clampWorkers(settings.maxWorkers);
    const otherLimit = maxWorkers !== store.data.settings.maxWorkers;
    store.data.settings = {
      ompPath: settings.ompPath,
      defaults: settings.defaults,
      mergeModel: settings.mergeModel,
      webui: settings.webui,
      maxWorkers,
      workerTokenCheck,
      progressReportMinutes,
      showProgressBars,
      desktopNotifications,
      orbit: settings.orbit === true,
      companion: settings.companion === true,
      preferredAccounts,
      disabledAccounts,
      fallbackModels: cleanFallbacks(settings.fallbackModels),
    };
    if (webuiKey) await store.setWebuiKey(webuiKey);
    // The tool is registered, and the orchestrator told its worker limit, when omp starts.
    if ((webui() !== null) !== hadAssistant || otherLimit) for (const entry of sessions.values()) entry.reload();
    if (progressReportMinutes !== reportedEvery) for (const entry of sessions.values()) entry.timeReports();
    applyOrbit();
    companion?.apply();
    changed();
    if (otherOmp) refreshQuotaAgain();
  },
  async webuiCatalog(settings: Settings['webui'], webuiKey: string) {
    try {
      return await new OpenWebUI(settings, webuiKey || store.webuiKey).catalog();
    } catch (error) {
      appendLog(store.folder, forLog((error as Error).message));
      throw error;
    }
  },
  /** `refresh` asks omp again instead of reusing the list read before. */
  setup: (refresh: boolean) => setupState(host.omp, async () => (await handlers.models(refresh)).models),
  // The two terminal commands are fixed here: the page cannot have anything else run.
  installOmp() {
    if (web) throw new Error('omp is installed by the container image.');
    // A saved path that leads nowhere would hide what is about to be installed.
    if (store.data.settings.ompPath && !existsSync(store.data.settings.ompPath)) {
      store.data.settings.ompPath = '';
      changed();
    }
    openTerminal(installCommand(WINDOWS), () => push({ type: 'recheck' }));
  },
  signIn() {
    if (web) throw new Error('Run omp login in the container terminal.');
    openTerminal(loginCommand(host.omp), () => push({ type: 'recheck' }));
  },
  async pickOmp() {
    const { dialog } = desktop();
    reveal();
    const picked = await dialog.showOpenDialog(
      window!,
      WINDOWS ? { title: 'Find omp.exe', properties: ['openFile'], filters: [{ name: 'omp', extensions: ['exe'] }] } : { title: 'Find omp', properties: ['openFile', 'showHiddenFiles'] },
    );
    const path = picked.filePaths[0];
    if (path) await handlers.saveSettings({ ...store.data.settings, ompPath: path }, '');
  },
  dialogResponse(id: string, choice: number) {
    resolveDialog(id, choice);
  },
  openLink(url: string) {
    if (/^https?:\/\//i.test(url)) void desktop().shell.openExternal(url);
  },
};

async function changeProfile(existing: boolean, update: () => Promise<void>) {
  if (changingProfile) throw new Error('Wait for the profile update to finish.');
  if (existing) {
    for (const live of sessions.values()) {
      if (live.hasWork && (live.record.desktopOnly || hasIsolated(live.record))) throw new Error('Wait for isolated sessions to finish before changing a profile.');
    }
  }
  changingProfile = true;
  try {
    await update();
    models = null;
    pickerProjects.clear();
    isolatedProviders = undefined;
    push({ type: 'app', app: fullSnapshot() });
  } finally {
    changingProfile = false;
  }
}

const profileHandlers = {
  saveIsolated: (input: IsolatedInput) => changeProfile(input.id !== undefined, () => saveIsolated(input, store.data.projects)),
  removeIsolated: (id: string) => changeProfile(true, () => removeIsolated(id)),
};

export type Handlers = typeof handlers & typeof profileHandlers;

const requestPreview = remotePreview({
  cwd(id) {
    requirePublic(id);
    const record = recordOf(id);
    if (record.isolated && !record.workspace) throw new Error('This session has no working copy.');
    return sessionProject(id);
  },
  async confirm(message, detail) {
    reveal();
    const answer = await desktop().dialog.showMessageBox(window!, {
      type: 'warning',
      message,
      detail,
      buttons: ['Cancel', 'Start preview'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return answer.response === 1;
  },
  start: handlers.previewStart,
});
function guardRemote(args: unknown[]) {
  if (typeof args[0] === 'string') requirePublic(args[0]);
}

const browser = new BrowserBridge(
  (method, args, profile) => {
    guardRemote(args);
    if (method.startsWith('preview') && (web || !profile?.())) throw new Error('Preview requires an approved desktop browser profile.');
    if (method === 'previewStart') return requestPreview(args, profile);
    if (web && method === 'snapshot') for (const dialog of pendingDialogs()) push({ type: 'dialog', dialog });
    return dispatch(handlers, method, args);
  },
  refreshStaleQuota,
  () => {
    if (window && !window.isDestroyed()) window.webContents.send('browserTabs', browser.state());
  },
  (tabId, preview) => companion?.preview(tabId, preview),
);

const browserFolder = join(data, 'browser');
let browserError: string | undefined;
let startingBrowser: Promise<void> | undefined;
async function enableBrowser() {
  const access = store.data.browserAccess ?? { profiles: [] };
  browserError = undefined;
  try {
    const endpoint = await browser.start(access);
    registerBrowser(browserFolder, endpoint);
    store.data.browserAccess = access;
    store.save();
  } catch (error) {
    browser.stop();
    browserError = (error as Error).message;
    withdrawEndpoint(browserFolder);
  }
}

const orbitHost: OrbitHost = {
  sessions: () =>
    store.data.sessions
      .flatMap(record => {
        if (record.desktopOnly || hasIsolated(record)) return [];
        const project = store.data.projects.find(entry => entry.id === record.projectId);
        if (!project) return [];
        const live = sessions.get(record.id);
        return {
          id: record.id,
          // omp ends the name of a transcript with the id of its session.
          ompId: record.sessionFile && /_([0-9a-f-]{36})\.jsonl$/.exec(record.sessionFile)?.[1],
          title: record.title,
          project: project.name,
          cwd: record.workspace?.cwd ?? project.path,
          model: record.planner.model || live?.model || '',
          busy: live?.isBusy ?? false,
          needsInput: live?.needsInput ?? false,
          updatedAt: record.updatedAt,
        };
      })
      .sort((a, b) => Number(b.needsInput) - Number(a.needsInput) || Number(b.busy) - Number(a.busy) || b.updatedAt - a.updatedAt),
  workspace: snapshot,
  call: async (method, args) => {
    guardRemote(args);
    if (method === 'previewStart') return requestPreview(args, () => (!web && store.data.settings.orbit ? 'Orbit' : undefined));
    return dispatch(handlers, method, args);
  },
  snapshot: async id => {
    requirePublic(id);
    return handlers.openSession(id);
  },
  prompt: async (id, text, queue) => handlers.prompt(id, text, [], queue),
  abort: async id => {
    requirePublic(id);
    return handlers.abort(id);
  },
  answer: (id, requestId, answer) => handlers.answer(id, requestId, answer),
  models: async () => (await handlers.models(false)).models,
  setModel: async (id, model) => {
    requirePublic(id);
    const { workers, workersOff } = recordOf(id);
    await handlers.assign(id, { model, thinking: '' }, workers, workersOff);
  },
  skills: async id => {
    requirePublic(id);
    return (await handlers.commands(recordOf(id).projectId)).flatMap(({ name, description, source }) => (source === 'skill' ? { name: name.replace(/^skill:/, ''), description } : []));
  },
};

/** Follows the setting. */
function applyOrbit() {
  if (web || !store.data.settings.orbit) return orbit?.stop();
  orbit ??= new OrbitBridge(store.folder, orbitHost);
  orbit.start().catch((error: Error) => appendLog(store.folder, `Orbit cannot connect: ${error.message}`));
}

function desktopSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) return;
  if (event.senderFrame.url.split(/[?#]/)[0] === pathToFileURL(PAGE).href) return window;
}

function trustDesktop(event: Electron.IpcMainInvokeEvent) {
  if (!desktopSender(event)) throw new Error('Unknown sender');
}

function registerDesktop() {
  const { ipcMain, screen, desktopCapturer, Menu, dialog } = desktop();
  const desktopHandlers = { ...handlers, ...interactiveHandlers(true), ...(desktopIsolatedEnabled && profileHandlers), snapshot: () => desktopSnapshot() };
  ipcMain.handle('call', (event, method: string, args: unknown[]) => {
    trustDesktop(event);
    return dispatch(desktopHandlers, method, args);
  });

  ipcMain.handle('browserTabs', event => {
    trustDesktop(event);
    return browser.state();
  });
  ipcMain.handle('browserAccess', async (event, action: BrowserActionRequest, id: string) => {
    trustDesktop(event);
    if (startingBrowser) await startingBrowser;
    if (quitting) throw new Error('Arkride is closing');
    if (action === 'enable') {
      if (!browser.status().enabled) await (startingBrowser = enableBrowser());
    } else if (action === 'stop') {
      browser.stop();
      browserError = undefined;
      delete store.data.browserAccess;
      store.save();
      withdrawEndpoint(browserFolder);
    } else if (action !== 'status') {
      browser.manage(action, id);
      if (action !== 'on' && action !== 'off') store.save();
    }
    return { ...browser.status(), error: browserError };
  });

  ipcMain.on('imageMenu', (event, src: string, x: number, y: number) => {
    const owner = desktopSender(event);
    if (!owner || typeof src !== 'string' || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const extension = imageExtension(src);
    if (!extension) return;
    const zoom = event.sender.getZoomFactor();
    const left = Math.floor(x * zoom);
    const top = Math.floor(y * zoom);
    const [width, height] = owner.getContentSize();
    if (left < 0 || top < 0 || left >= width || top >= height) return;

    Menu.buildFromTemplate([
      {
        label: 'Save image as…',
        click: async () => {
          try {
            const { canceled, filePath } = await dialog.showSaveDialog(owner, {
              defaultPath: `image.${extension}`,
              filters: [{ name: `${extension.toUpperCase()} image`, extensions: [extension] }],
            });
            if (!canceled) await writeFile(filePath, src.slice(src.indexOf(',') + 1), 'base64');
          } catch (error) {
            dialog.showErrorBox('Arkride cannot save the image', (error as Error).message);
          }
        },
      },
      { label: 'Copy image', click: () => event.sender.copyImageAt(left, top) },
    ]).popup({ window: owner });
  });

  // Not one of the handlers, so the paired browser cannot call it.
  ipcMain.handle('screenshot', async event => {
    trustDesktop(event);
    const shot = window!;
    const display = screen.getDisplayMatching(shot.getBounds());
    companion?.suspend(true);
    return captureBehindWindow(shot, MAC, async () => {
      // Long enough for the window to leave the screen.
      await delay(250);
      const { width, height } = display.size;
      const sources = await desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width * display.scaleFactor), height: Math.round(height * display.scaleFactor) } })
        // macOS refuses outright without the permission to record the screen.
        .catch(() => []);
      const picture = (sources.find(source => source.display_id === String(display.id)) ?? sources[0])?.thumbnail;
      if (!picture || picture.isEmpty()) {
        throw new Error(`The screen could not be captured.${MAC ? ' Allow Arkride under System Settings → Privacy & Security → Screen Recording, then restart it.' : ''}`);
      }
      let bytes = picture.toPNG();
      let mimeType = 'image/png';
      if (bytes.length > 20 * 1024 * 1024) {
        bytes = picture.toJPEG(90);
        mimeType = 'image/jpeg';
      }
      return { mimeType, data: bytes.toString('base64') };
    }).finally(() => companion?.suspend(false));
  });
}

function createWindow() {
  const { BrowserWindow, app } = desktop();
  const { Background, notify } = tray!;
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 860,
    minHeight: 560,
    show: false,
    backgroundColor: '#080808',
    titleBarStyle: 'hidden',
    // Either way the page learns where the system's buttons are, as `env(titlebar-area-*)`.
    titleBarOverlay: MAC ? { height: 40 } : { color: '#00000000', symbolColor: '#ff7a1a', height: 40 },
    // Centred in the 40px title bar.
    ...(MAC && { trafficLightPosition: { x: 14, y: 13 } }),
    // A packaged app takes the icon of its exe.
    ...(!app.isPackaged && !MAC && { icon: join(__dirname, '../../build/icon.ico') }),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  // macOS has one menu for the whole app, set at start.
  if (!MAC) window.setMenu(null);
  window.on('closed', () => {
    window = null;
    recoverOnReveal = undefined;
    // It must not keep the app going by itself.
    companion?.destroy();
  });
  window.on('focus', () => companion?.seen());
  window.on('blur', () => companion?.refresh());
  window.on('move', () => companion?.follow());
  window.on('resize', () => companion?.follow());
  window.once('ready-to-show', () => window?.show());
  window.on('focus', refreshStaleQuota);
  window.on('show', refreshStaleQuota);
  window.on('focus', checkForUpdate);
  window.webContents.setWindowOpenHandler(({ url }) => {
    handlers.openLink(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  const loaded = window;
  window.webContents.on('dom-ready', () => resendDialogs(loaded));
  background = new Background(window, work, () => void confirmQuit());
  let closing = false;
  window.on('close', event => {
    // An update asked first, in the window.
    if (quitting || (updating && !building) || !work().length) {
      closing = true;
      return;
    }
    event.preventDefault();
    // Hidden while full screen, a macOS window leaves a black screen behind.
    if (MAC && window!.isFullScreen()) {
      window!.once('leave-full-screen', () => background!.hide());
      window!.setFullScreen(false);
    } else background!.hide();
    // Unsaid while notifications are off, so that it is still said once they are on.
    if (store.data.toldAboutTray || !store.data.settings.desktopNotifications) return;
    store.data.toldAboutTray = true;
    saver.save();
    const icon = MAC ? 'menu bar' : 'tray';
    notify('Arkride is still running', `Work goes on in the background. Open or quit Arkride from its ${icon} icon.`, reveal);
  });
  // Windows is shutting down or signing out: end omp now rather than leave it to be killed.
  window.on('session-end', () => app.quit());
  recoverOnReveal = watchRenderer(
    loaded,
    PAGE,
    () => !closing && !quitting && !(updating && !building) && !loaded.isDestroyed() && !loaded.webContents.isDestroyed(),
    async () => {
      try {
        const { response } = await desktop().dialog.showMessageBox(loaded, {
          type: 'error',
          message: 'Arkride could not display the window.',
          detail: 'Retry loading the interface without restarting your sessions.',
          buttons: ['Retry', 'Cancel'],
          cancelId: 1,
        });
        return response === 0;
      } catch (error) {
        appendLog(data, forLog(`Could not offer a window reload: ${(error as Error).message}`));
        return false;
      }
    },
  );
  companion?.apply();
}

function restoreWorkspaces() {
  dispatchTimer = setInterval(() => {
    if (quitting || updating) return;
    void dispatcher.tick().catch((error: Error) => {
      clearInterval(dispatchTimer);
      appendLog(store.folder, forLog(`Dispatch stopped: ${error.message}`));
    });
  }, 2000);
  const temporary = cleanStaleTemp().catch((error: Error) => appendLog(store.folder, forLog(`Could not clean temporary files: ${error.message}`)));
  const failed = (error: Error) => appendLog(store.folder, forLog(`Could not clean workspaces: ${error.message}`));
  const cleanup = workspaces.cleanup(store, failed).catch(failed);
  void Promise.all([temporary, cleanup]).then(() => storageReady.resolve());
  // One at a time: each runs git over a whole copy.
  void (async () => {
    for (const { id, workspace } of store.data.sessions) if (workspace) await readChanges(id);
  })();
  void refreshQuota();
  quotaTimer = setInterval(() => {
    if (browser.connected || (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized())) void refreshQuota();
  }, QUOTA_EVERY_MS);
}

function flush() {
  clearInterval(dispatchTimer);
  cleanupPreviews();
  saver.flush();
  clearInterval(updateTimer);
  clearInterval(quotaTimer);
  clearTimeout(quotaSoon);
}

async function serve() {
  store = new Store(data, webCipher(data));
  await store.readWebuiKey();
  if (store.damaged) void ask({ id: randomUUID(), kind: 'warning', buttons: ['OK'], message: 'Arkride could not read its saved data', detail: `The damaged file was kept as:\n${store.damaged}` });
  restoreWorkspaces();
  const server = startWeb(data, join(__dirname, '../renderer'), browser, () => host.omp);
  const stop = async () => {
    if (quitting) return;
    quitting = true;
    server.close();
    browser.stop();
    await Promise.allSettled([...sessions.values()].map(entry => entry.stop()));
    flush();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (web) void serve();
else {
  const { app, nativeTheme, dialog, Menu, safeStorage } = desktop();
  if (primary) {
    registerDesktop();
    // Before anything starts omp, git or a terminal.
    if (MAC) adoptLoginPath();
    app.setAppUserModelId('dev.zerom.arkride');
    app.on('second-instance', reveal);
    // The interface is black in every Windows theme; native dialogs and menus follow it.
    nativeTheme.themeSource = 'dark';
    void app.whenReady().then(() => {
      try {
        store = new Store(data, safeStorage);
        if (desktopIsolatedEnabled) {
          for (const project of store.data.projects) migratePrivateRoles(project, store.data.sessions);
          for (const { project, sessions } of store.data.archived) migratePrivateRoles(project, sessions);
        }
        tray!.allowNotifications(() => store.data.settings.desktopNotifications);
      } catch (error) {
        // Not damage, which `Store` deals with: the file could not be read or moved. Nothing is written over it.
        dialog.showErrorBox('Arkride cannot read its saved data', (error as Error).message);
        app.quit();
        return;
      }
      const link = openPeer(
        snapshot,
        id => sessions.get(id)?.agents.find(agent => agent.meta.kind === 'main')?.meta.progressPercent,
        status => {
          peer = status;
          if (window && !window.isDestroyed()) window.webContents.send('push', { type: 'app', app: desktopSnapshot(fullSnapshot()) });
        },
      );
      if (link) {
        void link.poll();
        const timer = setInterval(link.poll, 4000);
        closePeer = () => {
          clearInterval(timer);
          link.stop();
        };
      }
      if (store.data.browserAccess) startingBrowser = enableBrowser();
      applyOrbit();
      companion = new companions!.Companion({
        enabled: () => !quitting && !!window && store.data.settings.companion === true,
        previews: enabled => browser.setPreviews(enabled),
        mainWindow: () => window,
        sessions: () =>
          [...sessions.values()].map(live => ({
            id: live.record.id,
            title: live.record.title,
            project: live.record.projectId,
            updatedAt: live.record.updatedAt,
            needsInput: live.needsInput,
            busy: live.isBusy,
            agents: live.agents,
            todos: live.todos,
            requests: live.requests,
            reports: live.record.reports,
            openItems: live.record.openItems,
            suggestions: live.record.suggestions,
          })),
        focused: () => !!window?.isFocused(),
        saveTodo: (id, text) => handlers.chooseItem(id, { source: '', text }, 'todo'),
        advise: (id, requestId, value) => handlers.answer(id, requestId, { value }),
        prompt: (id, text) => handlers.prompt(id, text, [], false),
        open(sessionId) {
          reveal();
          // The click was on another window of ours; macOS does not bring the app forward for that.
          if (MAC) app.focus({ steal: true });
          if (sessionId) push({ type: 'focus', sessionId });
        },
        hide() {
          store.data.settings = { ...store.data.settings, companion: false };
          companion!.apply();
          changed();
        },
        position: () => store.data.companionPosition,
        savePosition(position) {
          store.data.companionPosition = position;
          saver.save();
        },
      });
      restoreWorkspaces();
      if (MAC) {
        // Without an Edit menu macOS has no copy or paste shortcuts.
        Menu.setApplicationMenu(
          Menu.buildFromTemplate([
            {
              label: app.name,
              submenu: [
                { role: 'about' },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { label: `Quit ${app.name}`, accelerator: 'Command+Q', click: () => void confirmQuit() },
              ],
            },
            { role: 'fileMenu' },
            { role: 'editMenu' },
            { role: 'windowMenu' },
          ]),
        );
        if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '../../build/icon.png'));
        app.on('activate', reveal);
      }
      createWindow();
      // Not waited for: the system may ask the user to unlock its keychain first.
      void store.readWebuiKey().then(() => {
        if (!store.data.webuiKey) return;
        // A session started meanwhile has no assistant yet.
        if (webui()) for (const entry of sessions.values()) entry.reload();
        changed();
      });
      const { damaged } = store;
      if (damaged) {
        window!.once('ready-to-show', () => {
          void showDialog(window, {
            id: randomUUID(),
            kind: 'warning',
            buttons: ['OK'],
            message: 'Arkride could not read its saved data, so it starts empty',
            detail: `The damaged file was kept as:\n${damaged}`,
          });
        });
      }
      updateTimer = setInterval(checkForUpdate, UPDATE_EVERY_MS);
      void checkForUpdate();
    });
    app.on('will-quit', flush);

    let stopped = false;
    // A macOS app stays in the Dock until it is quit.
    app.on('window-all-closed', () => {
      if (!MAC) app.quit();
    });
    app.on('before-quit', event => {
      quitting = true;
      browser.stop();
      closePeer?.();
      if (store?.data.browserAccess) {
        try {
          withdrawEndpoint(browserFolder);
        } catch (error) {
          appendLog(data, `Could not remove the browser endpoint: ${(error as Error).message}`);
        }
      }
      orbit?.stop();
      companion?.destroy();
      background?.dispose(); // Stopping below is not work finishing.
      if (stopped || sessions.size === 0) return;
      event.preventDefault();
      void Promise.all([...sessions.values()].map(entry => entry.stop())).finally(() => {
        stopped = true;
        app.quit();
      });
    });
  }
}
