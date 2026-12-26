import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { routeCommand, takesAttachments } from '../shared/commands.ts';
import type { AppSnapshot, Assignment, CommandInfo, ImageAttachment, Item, ModelChoice, SessionInfo, SessionSnapshot, UiAnswer, UiRequest } from '../shared/types.ts';
import type { Handlers } from './main.ts';
import type { CheckpointInfo } from '../shared/workspaceTools.ts';

// The whole workspace for Orbit's own screens, behind the bridge's `/workspace`, `/session` and `/do`. The first two are
// asked again and again, so an answer the phone already has is not sent twice. `/do` reaches only the handlers named
// here, and each field is checked first: what the phone sends is not trusted as the window is.

/** Items of one agent the phone is shown, the latest. */
const WINDOW = 120;
/** Session answers whose items are remembered, to send only what changed since. */
const MAX_KNOWN = 32;
/** What Orbit keeps of a message or a tool's output. */
export const MAX_TEXT = 16_000;
const MAX_ARG = 2000;
const MAX_DIFF = 200_000;
const MAX_MESSAGE = 60_000;
const MAX_IMAGES = 4;
/** An action still running by then is asked about again, as a job. */
const HAND_OFF_MS = 10_000;
const KEEP_JOB_MS = 10 * 60_000;

export interface WorkspaceHost {
  workspace(): AppSnapshot;
  /** Opens the session, one that is only saved too. */
  snapshot(id: string): Promise<SessionSnapshot>;
  /** Any of the window's handlers; `actions` decides which are reached. */
  call(method: keyof Handlers, args: unknown[]): Promise<unknown>;
}

type Input = Record<string, unknown>;

export const cut = (text: string, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max)}\n…` : text);

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16);

/** `answer` when it is one the question takes. Forms and secrets are answered on the computer. */
export function validAnswer({ method, secret, options }: UiRequest, answer: unknown): UiAnswer | undefined {
  if (method === 'form' || secret || typeof answer !== 'object' || answer === null) return undefined;
  if ('cancelled' in answer) return answer.cancelled === true ? { cancelled: true } : undefined;
  if (method === 'confirm') return 'confirmed' in answer && typeof answer.confirmed === 'boolean' ? { confirmed: answer.confirmed } : undefined;
  if (!('value' in answer) || typeof answer.value !== 'string' || answer.value.length > MAX_MESSAGE) return undefined;
  return method !== 'select' || options?.includes(answer.value) ? { value: answer.value } : undefined;
}

// ---- What the phone is shown

function cutArgs(value: unknown): unknown {
  if (typeof value === 'string') return cut(value, MAX_ARG);
  if (Array.isArray(value)) return value.map(cutArgs);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cutArgs(entry)]));
}

function trimmed(item: Item): Item {
  switch (item.kind) {
    case 'user':
      return { ...item, text: cut(item.text), ...(item.images && { images: item.images.map(() => '') }) };
    case 'tool':
      return { ...item, args: cutArgs(item.args), output: cut(item.output), ...(item.diff !== undefined && { diff: cut(item.diff) }) };
    case 'skill':
      return { ...item, ...(item.prompt !== undefined && { prompt: cut(item.prompt) }) };
    default:
      return { ...item, text: cut(item.text) };
  }
}

const shownAgents = ({ agents, removed }: SessionSnapshot) => agents.filter(({ meta }) => meta.kind !== 'main' && !removed.includes(meta.id));

// ---- What the phone sends

const invalid = (name: string) => new Error(`Invalid ${name}`);

const isObject = (value: unknown): value is Input => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A name or id; ids are then looked up. */
function text(value: unknown, name: string, max = 300) {
  if (typeof value !== 'string' || !value || value.length > max) throw invalid(name);
  return value;
}

function flag(value: unknown, name: string) {
  if (typeof value !== 'boolean') throw invalid(name);
  return value;
}

const optionalFlag = (value: unknown, name: string) => (value === undefined ? undefined : flag(value, name));

function texts(value: unknown, name: string) {
  if (!Array.isArray(value) || value.length > 1000) throw invalid(name);
  return value.map(entry => text(entry, name));
}

function oneOf<T extends string>(value: unknown, choices: readonly T[], name: string) {
  const found = choices.find(choice => choice === value);
  if (found === undefined) throw invalid(name);
  return found;
}

function imagesOf(value: unknown): ImageAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_IMAGES) throw invalid('images');
  return value.map(image => {
    if (!isObject(image) || typeof image.data !== 'string' || !image.data || /[^A-Za-z0-9+/=]/.test(image.data)) throw invalid('images');
    return { mimeType: oneOf(image.mimeType, ['image/jpeg', 'image/png'], 'images'), data: image.data };
  });
}

/** A message; its text may be empty when it carries pictures. */
function messageOf(value: unknown, images: ImageAttachment[]) {
  if (typeof value !== 'string') throw invalid('text');
  const typed = value.trim();
  if (!typed && !images.length) throw new Error('Write a message first');
  if (typed.length > MAX_MESSAGE) throw new Error('This message is too long');
  return typed;
}

function choiceOf(value: unknown, name: string): ModelChoice {
  if (!isObject(value) || typeof value.model !== 'string' || typeof value.thinking !== 'string') throw invalid(name);
  const { model, thinking } = value;
  if (model.length > 300 || !/^(?:[^\s/-][^\s/]*\/\S+)?$/.test(model) || !/^[\w-]{0,40}$/.test(thinking)) throw invalid(name);
  return { model, thinking };
}

function workersOf(value: unknown): ModelChoice[] {
  if (!Array.isArray(value) || value.length > 50) throw invalid('workers');
  return value.map(entry => {
    const choice = choiceOf(entry, 'workers');
    if (!choice.model) throw invalid('workers');
    return choice;
  });
}

function assignmentOf(value: unknown): Assignment {
  if (!isObject(value)) throw invalid('assignment');
  return {
    planner: choiceOf(value.planner, 'planner'),
    workers: workersOf(value.workers),
    approval: oneOf(value.approval, ['yolo', 'write', 'always-ask'], 'approval'),
    workersOff: optionalFlag(value.workersOff, 'workersOff'),
    isolated: optionalFlag(value.isolated, 'isolated'),
  };
}

/** Of the copy, as its review lists it: an error about another one could name a folder of this computer. */
function pathOf(value: unknown) {
  const path = text(value, 'path', 4096);
  if (/^(?:[\\/]|[A-Za-z]:)/.test(path) || path.split(/[\\/]/).includes('..')) throw invalid('path');
  return path;
}

// ---- What the phone may do

/** One of the window's handlers, with its own types. */
const call = <K extends keyof Handlers>(host: WorkspaceHost, method: K, ...args: Parameters<Handlers[K]>) => host.call(method, args) as Promise<Awaited<ReturnType<Handlers[K]>>>;

function projectOf(host: WorkspaceHost, value: unknown) {
  const id = text(value, 'projectId');
  if (!host.workspace().projects.some(project => project.id === id)) throw new Error('This project no longer exists');
  return id;
}

function sessionsOf(host: WorkspaceHost, projectId: string, value: unknown) {
  const ids = texts(value, 'sessionIds');
  if (!ids.length) throw invalid('sessionIds');
  const known = new Set(host.workspace().sessions.flatMap(session => (session.projectId === projectId ? session.id : [])));
  if (!ids.every(id => known.has(id))) throw new Error('This session no longer exists');
  return ids;
}

const reviewedOf = (value: unknown) => (value === undefined ? [] : texts(value, 'reviewed'));

/** A worker the user has not removed. Opening the session first also loads the ones that are only saved. */
async function workerOf(host: WorkspaceHost, sessionId: string, value: unknown) {
  const id = text(value, 'agent');
  const worker = shownAgents(await host.snapshot(sessionId)).find(({ meta }) => meta.id === id);
  if (!worker) throw new Error('This worker no longer exists');
  return worker;
}

/** The message as omp is to get it: the commands that only the window or a terminal can run are refused. */
async function outgoing(host: WorkspaceHost, projectId: string, typed: string, images: ImageAttachment[], queue: boolean) {
  if (!typed.startsWith('/')) return { message: typed, queue };
  // Without the list, as in the window before it has loaded, the commands Arkride knows decide.
  const commands: CommandInfo[] | undefined = await call(host, 'commands', projectId).catch(() => undefined);
  const word = (line: string) => line.split(/[\s:]/, 1)[0]!;
  const route = routeCommand(typed, commands);
  let message = typed;
  if (route.kind === 'unavailable') throw new Error(route.reason);
  if (route.kind === 'terminal') throw new Error(`${word(typed)} opens a terminal. Use it in Arkride on the computer.`);
  if (route.kind === 'arkride') {
    if (route.name !== 'queue') throw new Error(`${word(typed)} only works in Arkride on the computer.`);
    if (!route.args) throw new Error('Write the message after /queue');
    message = route.args;
    if (routeCommand(message, commands).kind !== 'omp') throw new Error(`${word(message)} can't be queued`);
    queue = true;
  }
  if (images.length && !takesAttachments(message, commands ?? [])) throw new Error(`${word(message)} cannot carry pictures. Send them with another message.`);
  return { message, queue };
}

/** On one session, whose id the phone sends as `id`. */
const sessionActions: Record<string, (host: WorkspaceHost, session: SessionInfo, input: Input) => Promise<unknown>> = {
  async prompt(host, { id, projectId }, input) {
    const images = imagesOf(input.images);
    const { message, queue } = await outgoing(host, projectId, messageOf(input.text, images), images, optionalFlag(input.queue, 'queue') ?? false);
    await call(host, 'prompt', id, message, images, queue);
  },
  async abort(host, { id }) {
    await call(host, 'abort', id);
  },
  async answer(host, { id }, input) {
    const { requests } = await host.snapshot(id);
    // Answered on the computer meanwhile, or not one of the choices.
    const request = requests.find(entry => entry.id === input.request);
    if (!request) throw new Error('The question changed. Check it again.');
    if (request.method === 'form' || request.secret) throw new Error('Answer this in Arkride on the computer.');
    const answer = validAnswer(request, input.answer);
    if (!answer) throw invalid('answer');
    await call(host, 'answer', id, request.id, answer);
  },
  async unqueue(host, { id }, input) {
    const worker = input.agent === null ? null : (await workerOf(host, id, input.agent)).meta.id;
    if (!isObject(input.message)) throw invalid('message');
    const message = { text: text(input.message.text, 'message', Infinity), queue: oneOf(input.message.queue, ['steering', 'followUp'], 'message') };
    const { removed } = await call(host, 'unqueue', id, worker, message);
    if (!removed) throw new Error('This message is no longer waiting');
  },
  async messageWorker(host, { id, projectId }, input) {
    const images = imagesOf(input.images);
    const typed = messageOf(input.text, images);
    const wanted = optionalFlag(input.queue, 'queue') ?? false;
    const { meta } = await workerOf(host, id, input.agent);
    if (meta.kind === 'webui' && (meta.status === 'running' || meta.status === 'waiting')) throw new Error('This worker is still answering. Wait until it is done.');
    // Open WebUI has no slash commands.
    const { message, queue } = meta.kind === 'webui' ? { message: typed, queue: wanted } : await outgoing(host, projectId, typed, images, wanted);
    await call(host, 'messageWorker', id, meta.id, message, images, queue);
  },
  async stopWorker(host, { id }, input) {
    await call(host, 'stopWorker', id, (await workerOf(host, id, input.agent)).meta.id);
  },
  async removeWorker(host, { id }, input) {
    await call(host, 'removeWorker', id, (await workerOf(host, id, input.agent)).meta.id);
  },
  async switchWorkerModel(host, { id }, input) {
    const { model } = choiceOf({ model: text(input.model, 'model'), thinking: '' }, 'model');
    await call(host, 'switchWorkerModel', id, (await workerOf(host, id, input.agent)).meta.id, model);
  },
  async decide(host, { id }, input) {
    const approve = flag(input.approve, 'approve');
    const callId = text(input.callId, 'callId');
    const { meta, items } = await workerOf(host, id, input.agent);
    if (!items.some(item => item.kind === 'tool' && item.callId === callId && item.status === 'pending')) throw new Error('This tool call no longer waits for approval');
    await call(host, 'decide', id, meta.id, callId, approve);
  },
  async assign(host, { id }, input) {
    await call(host, 'assign', id, choiceOf(input.planner, 'planner'), workersOf(input.workers), optionalFlag(input.workersOff, 'workersOff'));
  },
  async setAdvisor(host, { id }, input) {
    await call(host, 'setAdvisor', id, flag(input.on, 'on'));
  },
  // Both handlers refuse an item that changed since the phone was shown it.
  async chooseItem(host, { id }, input) {
    await call(host, 'chooseItem', id, text(input.item, 'item'), oneOf(input.action, ['todo', 'now', 'draft'], 'action'));
  },
  async closeItem(host, { id }, input) {
    await call(host, 'closeItem', id, text(input.version, 'version'), flag(input.resolved, 'resolved'));
  },
  forkSession: (host, { id }) => call(host, 'forkSession', id),
  async removeSession(host, { id }) {
    await call(host, 'removeSession', id);
  },
  workspaceReview: (host, { id }) => call(host, 'workspaceReview', id),
  workspaceDiff: async (host, { id }, input) => cut(await call(host, 'workspaceDiff', id, pathOf(input.path)), MAX_DIFF),
  // The revision is not optional here: without one, whatever the copy holds by now would be applied.
  workspaceFinalize: async (host, { id }, input) => call(host, 'workspaceFinalize', id, text(input.revision, 'revision'), reviewedOf(input.reviewed)),
  workspaceUpdate: (host, { id }) => call(host, 'workspaceUpdate', id),
};

/** A mission may contain excerpts of logs or prompts. Never send a host diagnostic verbatim. */
function missionText(value: string) {
  if (
    /(?:\b[a-z]:[\\/]|\\\\[^\\]|(?:^|[\s"'(])\/(?:Users|home|var|tmp|private|opt|etc|root|mnt|config|projects|Volumes)\/|-----BEGIN [^\n]*PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|sk-[\w-]{12}|AKIA[A-Z0-9]{16}|Bearer\s+\S+)|(?:password|secret|token|api[-_]?key|authorization|cookie)["']?\s*[:=]\s*\S|:\/\/[^/\s]+:[^/\s]+@)/i.test(
      value,
    )
  )
    return '[Private text hidden]';
  return value;
}

function checkpointInfo({ id, name, at, count }: CheckpointInfo) {
  return { id, name: missionText(name), at, count };
}

function count(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw invalid('number');
  return value;
}

function uuid(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) throw invalid('record id');
  return value;
}

/** Positional, like the desktop methods, but never an unchecked forwarding path to them. */
async function mission(host: WorkspaceHost, { method, args }: Input) {
  if (typeof method !== 'string' || !Array.isArray(args)) throw invalid('mission');
  const arity = (size: number) => {
    if (args.length !== size) throw invalid('mission arguments');
  };
  const session = () => {
    const id = text(args[0], 'session');
    if (!host.workspace().sessions.some(entry => entry.id === id)) throw invalid('session');
    return id;
  };
  switch (method) {
    case 'boardSearch': {
      arity(1);
      const query = text(args[0], 'query', 256).trim();
      if (!query) throw invalid('query');
      const { hits, unavailable } = await call(host, method, query);
      return { hits: hits.map(({ id, source, excerpt }) => ({ id, source: missionText(source), excerpt: missionText(excerpt) })), unavailable };
    }
    case 'boardHandoff': {
      arity(1);
      const json = text(args[0], 'handoff', 256000);
      if (Buffer.byteLength(json) > 256000) throw invalid('handoff');
      const { format, task, context, unfinished, diff } = await call(host, method, json);
      if ([task, context, ...unfinished, diff].some(value => missionText(value) !== value)) throw invalid('private text in handoff');
      return { format, task, context, unfinished, diff };
    }
    case 'boardGithub':
    case 'boardCreatePr': {
      arity(method === 'boardGithub' ? 3 : 6);
      const repo = text(args[0], 'repository');
      if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repo) || /\/\.{1,2}$/.test(repo)) throw invalid('repository');
      if (method === 'boardGithub') {
        const { title, body, state, url, details } = await call(host, method, repo, count(args[1], 1, Number.MAX_SAFE_INTEGER), oneOf(args[2], ['issue', 'pr'], 'kind'));
        if (!/^https:\/\/github\.com\//i.test(url)) throw invalid('GitHub URL');
        return { title: missionText(title), body: missionText(body), state, url, details: details.map(missionText) };
      }
      const base = text(args[1], 'base', 200),
        head = text(args[2], 'head', 200);
      const title = text(args[3], 'title', 256).trim(),
        body = args[4];
      if (
        args[5] !== true ||
        base === head ||
        [base, head].some(name => !/^\w[\w./-]*$/.test(name) || /\.\.|\/\.|\/\/|\.lock(?:\/|$)|[./]$/.test(name)) ||
        !title ||
        typeof body !== 'string' ||
        body.length > 16000 ||
        [title, body].some(value => value.includes('\0') || missionText(value) !== value)
      )
        throw invalid('pull request');
      const url = await call(host, method, repo, base, head, title, body, true);
      if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(url)) throw invalid('pull request URL');
      return url;
    }
    case 'missionStart':
    case 'missionQueue':
    case 'dispatchSchedule': {
      arity(method === 'missionStart' ? 3 : 5);
      const project = projectOf(host, args[0]);
      const assignment = assignmentOf(args[1]);
      const prompt = messageOf(args[2], []);
      if (
        !assignment.isolated ||
        assignment.approval !== 'always-ask' ||
        /^[!/]/.test(prompt) ||
        prompt.includes('\0') ||
        [assignment.planner, ...assignment.workers].some(choice => choice.model.includes('\0') || choice.thinking.startsWith('-'))
      )
        throw invalid('isolated mission');
      if (method === 'missionStart') return call(host, method, project, assignment, prompt);
      if (method === 'dispatchSchedule') return call(host, method, project, assignment, prompt, count(args[3], 0, 2), count(args[4], 1, 525600));
      if (!Array.isArray(args[3]) || args[3].length > 100) throw invalid('prerequisites');
      const after = args[3].length ? sessionsOf(host, project, args[3]) : [];
      return call(host, method, project, assignment, prompt, after, count(args[4], 0, 2));
    }
    case 'dispatchStatus': {
      arity(1);
      const { cost, unknown, running, paused, concurrency, limit, jobs, schedules, sessions } = await call(host, method, projectOf(host, args[0]));
      return {
        cost,
        unknown,
        running,
        paused,
        concurrency,
        limit,
        jobs: jobs.map(({ id, after, schedule, session, status, at, reason, result, priority, prompt }) => ({
          id,
          after,
          schedule,
          session,
          status,
          at,
          priority,
          prompt: missionText(prompt),
          reason: reason && missionText(reason),
          result: result && missionText(result),
        })),
        schedules: schedules.map(({ id, minutes, next, enabled, priority, prompt }) => ({ id, minutes, next, enabled, priority, prompt: missionText(prompt) })),
        sessions: sessions.map(({ id, title, at, open, busy, completed, result }) => ({
          id,
          title: missionText(title),
          at,
          busy,
          completed,
          result: missionText(result),
          open: open?.map(({ id, version, deferred, kind, text }) => ({ id, version, deferred, kind, text: missionText(text) })),
        })),
      };
    }
    case 'dispatchPause':
      arity(1);
      return call(host, method, flag(args[0], 'pause'));
    case 'dispatchConcurrency':
      arity(1);
      return call(host, method, count(args[0], 1, 8));
    case 'dispatchLimit': {
      arity(2);
      const limit = args[1];
      if (limit !== null && (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0)) throw invalid('limit');
      return call(host, method, projectOf(host, args[0]), limit);
    }
    case 'dispatchCancel':
      arity(1);
      return call(host, method, uuid(args[0]));
    case 'dispatchScheduleAction':
      arity(2);
      return call(host, method, uuid(args[0]), oneOf(args[1], ['enable', 'disable', 'remove'], 'schedule action'));
    case 'checkpointList': {
      arity(1);
      const { entries } = await call(host, method, session());
      return { entries: entries.map(checkpointInfo) };
    }
    case 'checkpointSave': {
      arity(2);
      const name = text(args[1], 'name', 100).trim();
      if (!name || name.includes('\0') || missionText(name) !== name) throw invalid('name');
      return checkpointInfo(await call(host, method, session(), name));
    }
    case 'checkpointCompare': {
      arity(2);
      const { revision, files } = await call(host, method, session(), uuid(args[1]));
      return { revision, files: files.map(({ path, action, from, to }) => ({ path: pathOf(path), action, from, to })) };
    }
    case 'checkpointRestore': {
      arity(4);
      const revision = text(args[2], 'revision');
      const selection: unknown = args[3];
      if (!/^[a-f0-9]{64}$/.test(revision) || !Array.isArray(selection) || !selection.length || selection.length > 10000) throw invalid('restore selection');
      const paths = selection.map(pathOf);
      if (paths.some(path => /[:\\\0]/.test(path) || path.split('/').some(part => !part || part === '.' || part.toLowerCase() === '.git'))) throw invalid('restore path');
      return checkpointInfo(await call(host, method, session(), uuid(args[1]), revision, paths));
    }
    case 'previewStart':
    case 'previewStatus':
    case 'previewStop': {
      arity(1);
      // The desktop host supplies the command only after local confirmation.
      const raw = await host.call(method, [session()]);
      if (raw === null) return null;
      if (!isObject(raw) || typeof raw.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{4,5}\/$/.test(raw.url)) throw invalid('preview');
      const port = count(Number(new URL(raw.url).port), 1024, 65535);
      const running = flag(raw.running, 'running');
      const state = running ? (raw.state === 'Ready' ? 'Ready' : 'Starting') : raw.state === 'Stopped' ? 'Stopped' : 'Exited';
      return { port, running, state };
    }
    default:
      throw invalid('mission method');
  }
}

const actions: Record<string, (host: WorkspaceHost, input: Input) => Promise<unknown>> = {
  async mission(host, input) {
    try {
      return await mission(host, input);
    } catch (error) {
      // Filesystem and CLI errors can contain absolute paths, command lines and provider identities.
      if (
        error instanceof Error &&
        /^(?:Project cost limit reached\. Review the estimate and limit\.|Files changed\. Compare the checkpoint again before restoring\.|Wait until the workspace is idle\.|Stop the preview before using checkpoints\.)$/.test(
          error.message,
        )
      )
        throw error;
      throw new Error('Mission request failed. Check the input and Arkride on the computer before retrying.');
    }
  },
  async createSession(host, input) {
    const projectId = projectOf(host, input.projectId);
    const assignment = assignmentOf(input.assignment);
    const images = imagesOf(input.images);
    const { message, queue } = await outgoing(host, projectId, messageOf(input.prompt, images), images, false);
    if (queue) throw new Error('There is no session yet to queue a message in');
    return call(host, 'createSession', projectId, assignment, message, images);
  },
  async projectFinalize(host, input) {
    const projectId = projectOf(host, input.projectId);
    return call(host, 'projectFinalize', projectId, sessionsOf(host, projectId, input.sessionIds), reviewedOf(input.reviewed));
  },
  async mergeSession(host, input) {
    const projectId = projectOf(host, input.projectId);
    return call(host, 'mergeSession', projectId, sessionsOf(host, projectId, input.sessionIds), reviewedOf(input.reviewed));
  },
  models: async host => (await call(host, 'models', false)).models,
  commands: async (host, input) => (await call(host, 'commands', projectOf(host, input.projectId))).filter(({ source }) => source !== 'arkride' && source !== 'terminal'),
  /** Without what tells whose accounts they are. */
  async quota(host) {
    const { accounts, error } = await call(host, 'quota');
    const counts = new Map<string, number>();
    return {
      accounts: accounts.map(({ provider, plan, windows, fetchedAt }) => {
        const n = (counts.get(provider) ?? 0) + 1;
        counts.set(provider, n);
        return { provider, plan, n, windows, fetchedAt };
      }),
      // The reason is omp's own output, with its folder and perhaps an address in it.
      ...(error && { error: 'The usage could not be refreshed. See Arkride on the computer.' }),
    };
  },
};

type Outcome = { result: unknown };

export class OrbitWorkspace {
  #host: WorkspaceHost;
  #handOff: () => Promise<unknown>;
  /** What the phone holds after each of the latest session answers, by revision, the latest last. */
  #known = new Map<string, { id: string; agent: string; start: number; hashes: string[] }>();
  /** Items are replaced when they change, never altered, so each is prepared once. */
  #items = new WeakMap<Item, { item: Item; hash: string }>();
  #jobs = new Map<string, Promise<Outcome>>();

  /** `handOff` resolves when an action has taken too long to wait for. */
  constructor(host: WorkspaceHost, handOff: () => Promise<unknown> = () => pause(HAND_OFF_MS, undefined, { ref: false })) {
    this.#host = host;
    this.#handOff = handOff;
  }

  /** Undefined for a route or session there is not. */
  async handle(route: string | undefined, input: unknown): Promise<object | undefined> {
    if (route !== '/workspace' && route !== '/session' && route !== '/do') return undefined;
    if (!isObject(input)) throw new Error('Invalid request');
    if (route === '/workspace') return this.#overview(input);
    return route === '/session' ? this.#session(input) : this.#do(input);
  }

  #find(id: unknown) {
    return this.#host.workspace().sessions.find(session => session.id === id);
  }

  async #overview({ since }: Input) {
    const { projects, sessions, finalizingProjects, settings } = this.#host.workspace();
    const progress: Record<string, number> = {};
    await Promise.all(
      sessions.map(async ({ id, running }) => {
        if (!running) return;
        // One removed meanwhile must not hide the others.
        const found = await this.#host.snapshot(id).catch(() => undefined);
        const percent = found?.agents.find(({ meta }) => meta.kind === 'main')?.meta.progressPercent;
        if (percent !== undefined) progress[id] = percent;
      }),
    );
    const content = {
      missions: true,
      projects: projects.map(({ id, name }) => ({ id, name })),
      sessions,
      finalizingProjects,
      defaults: settings.defaults,
      maxWorkers: settings.maxWorkers,
      showProgressBars: settings.showProgressBars,
      // In the order of the sessions, not of the answers.
      progress: Object.fromEntries(sessions.flatMap(({ id }) => (progress[id] === undefined ? [] : [[id, progress[id]]]))),
    };
    const revision = hash(content);
    return since === revision ? { revision, unchanged: true } : { revision, ...content };
  }

  #prepared(item: Item) {
    let found = this.#items.get(item);
    if (!found) {
      const short = trimmed(item);
      this.#items.set(item, (found = { item: short, hash: hash(short) }));
    }
    return found;
  }

  async #session({ id, agent: wanted, since }: Input) {
    const session = this.#find(id);
    if (!session) return undefined;
    const snapshot = await this.#host.snapshot(session.id);
    const main = snapshot.agents.find(({ meta }) => meta.kind === 'main')!;
    const workers = shownAgents(snapshot);
    const { meta, items } = workers.find(entry => entry.meta.id === wanted) ?? main;
    const start = Math.max(0, items.length - WINDOW);
    const shown = items.slice(start).map(item => this.#prepared(item));
    const hashes = shown.map(entry => entry.hash);
    const content = {
      id: session.id,
      agent: meta.id,
      agents: [main, ...workers].map(entry => entry.meta),
      start,
      total: items.length,
      todos: snapshot.todos,
      requests: snapshot.requests.map(({ html, ...request }) => request),
      queued: snapshot.queued,
      git: snapshot.git,
      reports: main.reports ?? [],
    };
    const revision = hash([content, hashes]);
    const before = typeof since === 'string' ? this.#known.get(since) : undefined;
    this.#known.delete(revision);
    this.#known.set(revision, { id: session.id, agent: meta.id, start, hashes });
    if (this.#known.size > MAX_KNOWN) this.#known.delete(this.#known.keys().next().value!);
    if (since === revision) return { revision, unchanged: true };
    const base = before?.id === session.id && before.agent === meta.id ? before : undefined;
    return {
      revision,
      ...(base && { base: since }),
      ...content,
      items: shown.flatMap(({ item, hash }, at) => (base && base.hashes[start + at - base.start] === hash ? [] : [[start + at, item]])),
    };
  }

  async #do(input: Input): Promise<object | undefined> {
    const { op } = input;
    if (typeof op !== 'string') throw invalid('op');
    if (op === 'job') {
      const done = this.#jobs.get(String(input.job));
      if (!done) throw new Error('Arkride no longer knows this action. Check whether it was done.');
      return this.#wait(String(input.job), done);
    }
    let work: Promise<unknown>;
    if (Object.hasOwn(sessionActions, op)) {
      const session = this.#find(input.id);
      if (!session) return undefined;
      work = sessionActions[op]!(this.#host, session, input);
    } else if (Object.hasOwn(actions, op)) work = actions[op]!(this.#host, input);
    else throw new Error('Unknown action');
    const job = randomUUID();
    const done = work.then((result): Outcome => ({ result: result ?? null }));
    const forget = () => void setTimeout(() => this.#jobs.delete(job), KEEP_JOB_MS).unref();
    const answer = await this.#wait(job, done);
    if ('job' in answer) {
      this.#jobs.set(job, done);
      // Also keeps a failure nobody asks about from ending Arkride.
      done.then(forget, forget);
    }
    return answer;
  }

  /** How it ended, or the job to ask about when it has not yet. */
  #wait(job: string, done: Promise<Outcome>): Promise<Outcome | { job: string }> {
    return Promise.race([done, this.#handOff().then(() => ({ job }))]);
  }
}
