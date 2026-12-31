import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ISOLATED_PROVIDER, isolatedId, isolatedModel, type IsolatedInput, type IsolatedProvider } from '../shared/isolated.ts';
import type { Project } from '../shared/types.ts';
import { LOCAL_COMMANDS, UNAVAILABLE } from '../shared/commands.ts';
import { isExecutable } from './setup.ts';

type Entry = Omit<IsolatedProvider, 'projectId'> & { root: string; profile: string; provider: string; reasoning?: boolean };
export type LocalProfile = Entry & { agent: string; omp: string };

class ProfileError extends Error {}
function requireValid(ok: unknown, message = 'Invalid isolated provider settings'): asserts ok {
  if (!ok) throw new ProfileError(message);
}

const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const reservedAliases = new Set([
  ...LOCAL_COMMANDS.flatMap(command => [command.name, ...(command.aliases ?? [])]),
  ...Object.keys(UNAVAILABLE),
  'isolated',
  'advisor',
  'advisor-configure',
  'clear',
  'btw',
  'mcp',
  'skill',
  'model',
  'models',
  'help',
  'compact',
  'export',
  'share',
  'session',
  'name',
  'reload',
  'context',
  'usage',
  'stats',
  'plan',
  'review',
  'thinking',
  'tools',
  'permissions',
  'undo',
  'redo',
  'stop',
  'cancel',
  'abort',
  'status',
  'provider',
  'auth',
  'token',
  'budget',
  'memory',
  'prompt',
]);
function settings({ name, model, modelName, baseUrl, alias, workerAccess = 'read-only' }: Omit<IsolatedProvider, 'projectId' | 'id'>) {
  requireValid(workerAccess === 'read-only' || workerAccess === 'read-write', 'Invalid isolated worker access');
  for (const field of [name, model, modelName, baseUrl]) requireValid(typeof field === 'string' && field.trim() && !/\p{Cc}/u.test(field));
  name = name.trim();
  model = model.trim();
  modelName = modelName.trim();
  baseUrl = baseUrl.trim();
  requireValid(name.length <= 100 && modelName.length <= 160);
  requireValid(model.length <= 256 && /^[a-z0-9][a-z0-9._+-]*(?:[/:][a-z0-9][a-z0-9._+-]*)*$/i.test(model), 'Invalid model ID');
  requireValid(alias === undefined || (typeof alias === 'string' && identifier.test(alias) && !reservedAliases.has(alias)), 'Invalid or reserved command alias');
  const invalidUrl = 'Enter an HTTPS base URL or local HTTP URL without credentials, query or fragment';
  requireValid(baseUrl.length <= 2048 && /^https?:\/\/[^/]/i.test(baseUrl) && !/[\s\\@?#]/.test(baseUrl) && URL.canParse(baseUrl), invalidUrl);
  const url = new URL(baseUrl);
  requireValid(!url.username && !url.password && (url.protocol === 'https:' || /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname)), invalidUrl);
  return { name, model, modelName, baseUrl, workerAccess, ...(alias ? { alias } : {}) };
}

function unique(entries: Entry[], entry: Entry) {
  requireValid(!entries.some(other => other.name.toLowerCase() === entry.name.toLowerCase() || (entry.alias && other.alias === entry.alias)), 'Choose a different provider name or command alias');
  requireValid(!entries.some(other => other.id === entry.id || other.profile === entry.profile || other.provider === entry.provider));
}

function parseRegistry(text: string) {
  const data: unknown = JSON.parse(text);
  requireValid(Array.isArray(data));
  const entries: Entry[] = [];
  for (const item of data) {
    const { id, root, profile, provider, reasoning } = item;
    requireValid(typeof id === 'string' && isolatedId(isolatedModel(id)) === id && typeof root === 'string' && isAbsolute(root));
    for (const token of [profile, provider]) requireValid(typeof token === 'string' && identifier.test(token) && !/^(main|default|isolated|aux|con|prn|nul|com\d|lpt\d)$/.test(token));
    requireValid(reasoning === undefined || typeof reasoning === 'boolean');
    const entry = { ...settings(item), id, root, profile, provider, reasoning };
    unique(entries, entry);
    entries.push(entry);
  }
  return entries;
}

function contains(root: string, path: string) {
  const from = relative(root, path);
  return !isAbsolute(from) && from !== '..' && !from.startsWith(`..${sep}`);
}
function projectRoot(path: string) {
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) return realpathSync.native(path);
  } catch {
    /* A saved project may be disconnected. */
  }
}

function directory(path: string, create = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info) requireValid(info.isDirectory() && realpathSync.native(path) === path);
  else if (create) mkdirSync(path, { mode: 0o700 });
  return path;
}

interface Registry {
  home: string;
  store: string;
  path: string;
  stamp: string;
  entries: Entry[];
}
let cached: Registry | undefined;
function registry() {
  const home = realpathSync.native(homedir());
  const store = directory(join(home, '.omp'));
  const path = join(store, 'arkride-isolated.json');
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  requireValid(!file || (file.isFile() && file.nlink === 1n));
  const stamp = file ? `${file.ino}:${file.ctimeNs}:${file.mtimeNs}:${file.size}` : '';
  if (cached?.path !== path || cached.stamp !== stamp) cached = { home, store, path, stamp, entries: file ? parseRegistry(readFileSync(path, 'utf8')) : [] };
  return cached;
}

function paths({ home, store }: Registry, entry: Entry, create = false): LocalProfile {
  const { root, profile } = entry;
  requireValid(projectRoot(root) === root && !contains(root, store) && !contains(store, root), 'Choose a project separate from omp settings');
  const local = process.env.LOCALAPPDATA;
  const exe = process.platform === 'win32' ? local && isAbsolute(local) && join(local, 'omp', 'omp.exe') : join(home, '.local', 'bin', 'omp');
  requireValid(exe && isExecutable(exe), 'Install omp before adding an isolated provider');
  const omp = realpathSync.native(exe);
  requireValid(statSync(omp).nlink === 1, 'Use an installed omp executable without hard links');
  requireValid(!contains(root, omp) && !contains(root, exe) && !/["`$%!\r\n]/.test(omp));
  directory(store, create);
  const profiles = directory(join(store, 'profiles'), create);
  const folder = directory(join(profiles, profile), create);
  const agent = directory(join(folder, 'agent'), create);
  requireValid(projectRoot(agent) === agent);
  for (const file of ['agent.db', 'agent.db-wal', 'agent.db-shm', 'mcp.json']) {
    const info = lstatSync(join(agent, file), { throwIfNoEntry: false });
    requireValid(!info || (info.isFile() && info.nlink === 1));
  }
  return { ...entry, agent, omp };
}

export function listIsolated(projects: Project[]): IsolatedProvider[] {
  const result: IsolatedProvider[] = [];
  try {
    const { entries } = registry();
    if (!entries.length) return result;
    const roots = projects.map(project => projectRoot(project.path));
    for (const { id, name, model, modelName, baseUrl, alias, workerAccess, root } of entries) {
      const project = projects[roots.indexOf(root)];
      result.push({ id, name, model, modelName, baseUrl, alias, workerAccess, projectId: project?.id ?? '' });
    }
  } catch {
    /* Never forward registry or filesystem errors to the desktop. */
  }
  return result;
}

export function resolveIsolated(id: string, cwd?: string): LocalProfile {
  try {
    const data = registry();
    const entry = data.entries.find(item => item.id === id);
    if (entry && (cwd === undefined || projectRoot(cwd) === entry.root)) return paths(data, entry);
  } catch {
    /* Use the same error for missing, unsafe and inaccessible profiles. */
  }
  throw new Error('Isolated provider is unavailable for this project');
}

export function isPrivateModel(modelOrProvider: string): boolean {
  if (ISOLATED_PROVIDER.test(modelOrProvider)) return true;
  const provider = modelOrProvider.trimStart().split(/[/:]/, 1)[0].toLowerCase();
  try {
    return registry().entries.some(entry => entry.provider === provider);
  } catch {
    return true;
  }
}

export function migrateIsolatedModel(model: string, cwd: string): string {
  try {
    const entry = registry().entries.find(item => model === `${item.provider}/${item.model}`);
    if (entry && projectRoot(cwd) === entry.root) return isolatedModel(entry.id);
  } catch {
    /* No migration without a verified local match. */
  }
  return model;
}

function importKey({ omp, agent, profile, provider }: LocalProfile, key: string) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'PATH', 'TEMP', 'TMP', 'TMPDIR']) env[name] = process.env[name];
  const child = childProcess.spawn(omp, ['--profile', profile, 'auth', 'import', '-'], { cwd: agent, env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.once('error', reject);
  child.stdin.once('error', reject);
  child.once('close', code => (code === 0 ? resolve() : reject(new ProfileError('Could not import the isolated API key'))));
  child.stdin.end(JSON.stringify({ version: 1, credentials: [{ provider, credential: { type: 'api_key', key } }] }));
  return promise;
}

// A concurrent save must not silently undo a removal while omp is importing a key.
async function update(change: (data: Registry) => Promise<{ entries: Entry[]; archiveMcp?: string }>) {
  try {
    const data = registry();
    const { entries, archiveMcp } = await change(data);
    requireValid(registry() === data, 'Isolated providers changed; please try again');
    const temporary = `${data.path}.${randomUUID()}`;
    try {
      writeFileSync(temporary, JSON.stringify(entries, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      // omp discovers mcp.json automatically. A changed grant must start with no active servers.
      if (archiveMcp && lstatSync(archiveMcp, { throwIfNoEntry: false })) renameSync(archiveMcp, `${archiveMcp}.${randomUUID()}.bak`);
      renameSync(temporary, data.path);
      cached = undefined;
    } finally {
      rmSync(temporary, { force: true });
    }
  } catch (error) {
    if (error instanceof ProfileError) throw error;
    throw new Error('Could not update the private omp profile');
  }
}

export function saveIsolated(input: IsolatedInput, projects: Project[]): Promise<void> {
  return update(async data => {
    const { id, apiKey, projectId } = input;
    const previous = data.entries.find(item => item.id === id);
    requireValid(id === undefined || previous, 'Unknown isolated provider');
    const fields = settings(input);
    const project = projects.find(item => item.id === projectId);
    const root = project && projectRoot(project.path);
    requireValid(projectId && root, 'Choose an available project');
    requireValid(typeof apiKey === 'string' && !/\s/.test(apiKey) && apiKey.length <= 8192, 'Invalid API key');
    requireValid(apiKey || previous?.baseUrl === fields.baseUrl, 'An API key is required for a new endpoint');
    const uuid = previous?.id ?? randomUUID();
    // Import merges credentials. A fresh provider keeps an old key from ever rotating into a new endpoint.
    const entry: Entry = {
      ...fields,
      id: uuid,
      root,
      profile: previous?.profile ?? `arkride-${uuid}`,
      provider: apiKey || !previous ? `private-${randomUUID()}` : previous.provider,
      reasoning: previous?.reasoning,
    };
    const rest = data.entries.filter(item => item !== previous);
    unique(rest, entry);
    for (const item of projects) {
      const path = projectRoot(item.path);
      requireValid(!path || !contains(path, data.store), 'Keep omp settings outside project folders');
    }
    const local = paths(data, entry, !previous);
    if (apiKey) await importKey(local, apiKey);
    const reset = previous && (root !== previous.root || fields.baseUrl !== previous.baseUrl);
    return { entries: previous ? data.entries.map(item => (item === previous ? entry : item)) : [...rest, entry], archiveMcp: reset ? join(local.agent, 'mcp.json') : undefined };
  });
}

export function removeIsolated(id: string): Promise<void> {
  return update(async data => {
    const entry = data.entries.find(item => item.id === id);
    requireValid(entry && !contains(entry.root, data.store), 'Unknown isolated provider');
    // omp has no single-key delete. Retire the binding, never delete a user's credential database.
    return { entries: data.entries.filter(item => item !== entry) };
  });
}
