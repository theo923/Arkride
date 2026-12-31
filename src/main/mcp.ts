import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { McpScope, McpServer, McpServerInput, McpTransport } from '../shared/types.ts';

/** omp's own `mcp.json` files; `project` is missing when no project is open. */
export interface McpFiles {
  user: string;
  project?: string;
  isolated?: boolean;
}

/** One server as written; fields Arkride does not know are kept. */
interface Entry {
  type?: McpTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
}

interface McpFile {
  $schema?: string;
  mcpServers?: Record<string, Entry>;
  /** Both lists count in the user file only. */
  disabledServers?: string[];
  enabledServers?: string[];
}

const SCHEMA = 'https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json';
/** omp's rule for server names. */
const NAME = /^[\w.:-]+(?: [\w.:-]+)*$/;

/** omp's agent directory, where the user's own configuration files are. */
export function agentDir() {
  const { PI_CONFIG_DIR, OMP_PROFILE, PI_PROFILE, PI_CODING_AGENT_DIR } = process.env;
  const root = join(homedir(), PI_CONFIG_DIR || '.omp');
  const profile = OMP_PROFILE || PI_PROFILE;
  return profile && profile !== 'default' ? join(root, 'profiles', profile, 'agent') : PI_CODING_AGENT_DIR || join(root, 'agent');
}

/** Where omp looks for the user's servers (omp://mcp-config.md). */
export const userMcpFile = () => join(agentDir(), 'mcp.json');

export const projectMcpFile = (project: string) => join(project, '.omp', 'mcp.json');

function validateIsolated(data: McpFile) {
  const invalid = new Error('Invalid isolated MCP configuration');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid;
  for (const list of [data.enabledServers, data.disabledServers]) {
    if (list !== undefined && (!Array.isArray(list) || list.some(name => typeof name !== 'string'))) throw invalid;
  }
  if (data.mcpServers === undefined) return;
  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) throw invalid;
  const names = new Set<string>();
  for (const [name, entry] of Object.entries(data.mcpServers)) {
    const key = name.toLowerCase();
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || names.has(key)) {
      throw new Error('Use distinct isolated server names starting with a letter, up to 64 letters, digits or underscores');
    }
    names.add(key);
    if (!entry || typeof entry !== 'object' || (entry.enabled !== undefined && typeof entry.enabled !== 'boolean')) throw invalid;
    const { type, command, url, args, cwd, env, headers } = entry;
    if (type !== undefined && !['stdio', 'http', 'sse'].includes(type)) throw invalid;
    const local = type ? type === 'stdio' : command !== undefined;
    const target = local ? command : url;
    if (typeof target !== 'string' || !target.trim() || (local ? url : command) !== undefined) throw invalid;
    if (args !== undefined && (!Array.isArray(args) || args.some(arg => typeof arg !== 'string'))) throw invalid;
    if (cwd !== undefined && typeof cwd !== 'string') throw invalid;
    for (const map of [env, headers]) {
      if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map) || Object.values(map).some(value => typeof value !== 'string'))) throw invalid;
    }
  }
}

function read(file: string, isolated = false): McpFile {
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as McpFile;
    if (isolated) validateIsolated(data);
    return data;
  } catch (error) {
    if (isolated) throw new Error('Could not read the isolated MCP configuration');
    throw new Error(`${file} could not be read: ${(error as Error).message}`);
  }
}

function write(file: string, data: McpFile) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${randomUUID()}.new`;
  writeFileSync(next, `${JSON.stringify({ $schema: SCHEMA, ...data }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  renameSync(next, file);
}

function fileOf(files: McpFiles, scope: McpScope) {
  if (files.isolated && (files.project !== undefined || scope !== 'user')) throw new Error('An isolated provider only accepts its own MCP profile');
  const file = files[scope];
  if (!file) throw new Error('Open a project to change its MCP servers');
  return file;
}

function entryOf(data: McpFile, name: string) {
  return data.mcpServers && Object.hasOwn(data.mcpServers, name) ? data.mcpServers[name] : undefined;
}

export interface McpLaunch {
  command?: string;
  args?: string[];
  remote: boolean;
  customRegistry: boolean;
}

function launch(entry: Entry): McpLaunch {
  return {
    command: entry?.command,
    args: entry?.args,
    remote: Boolean(entry?.url || (entry?.type && entry.type !== 'stdio')),
    customRegistry: Object.keys(entry?.env ?? {}).some(key => /^(npm_config_registry|(?:pip|uv)_(?:extra_|default_)?index(?:_url)?)$/i.test(key)),
  };
}

export function mcpLaunches(file: string) {
  return Object.entries(read(file).mcpServers ?? {}).map(([name, entry]) => ({ name, launch: launch(entry) }));
}

/** Registry checks are asynchronous. Change only the checked argument in the latest file. */
export function updateMcpArg(file: string, name: string, checked: McpLaunch, index: number, value: string) {
  const data = read(file);
  const entry = entryOf(data, name);
  if (!entry?.args || !isDeepStrictEqual(launch(entry), checked)) return false;
  entry.args[index] = value;
  write(file, data);
  return true;
}

const without = (list: string[] | undefined, name: string) => list?.filter(entry => entry !== name);

export function isolatedServers(files: McpFiles): string[] {
  if (!files.isolated) throw new Error('An isolated provider requires an isolated MCP profile');
  return listMcp(files)
    .filter(server => server.enabled)
    .map(server => server.name);
}

export function listMcp(files: McpFiles): McpServer[] {
  const user = read(fileOf(files, 'user'), files.isolated);
  const denied = new Set(user.disabledServers);
  const allowed = new Set(user.enabledServers);
  const listed = (scope: McpScope, data: McpFile) =>
    Object.entries(data.mcpServers ?? {}).map(([name, { type, command, args, cwd, url, env, headers, enabled }]): McpServer => ({
      name,
      scope,
      transport: type ?? (url && !command ? 'http' : 'stdio'),
      command,
      args,
      cwd,
      url,
      // Names only: the values stay here.
      envKeys: Object.keys(env ?? {}),
      headerKeys: Object.keys(headers ?? {}),
      enabled: !denied.has(name) && (files.isolated ? enabled === true : enabled !== false || allowed.has(name)),
    }));
  return [...listed('user', user), ...(files.project ? listed('project', read(files.project)) : [])];
}

/** The env or header map to write: `null` keeps the saved value, a name left out goes. */
function secrets(saved: Record<string, string> = {}, input: Record<string, string | null> | undefined) {
  if (!input) return saved;
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      const kept = value ?? (Object.hasOwn(saved, key) ? saved[key] : undefined);
      if (kept === undefined) throw new Error(`There is no saved value for ${key}`);
      return [key, kept];
    }),
  );
}

export function saveMcp(files: McpFiles, { name, scope, transport, command, args, cwd, url, env, headers }: McpServerInput) {
  if (!NAME.test(name) || name.length > 100 || name === '__proto__') throw new Error('Use letters, numbers, spaces and _ . : - in a server name');
  if (transport === 'stdio' ? !command : !url) throw new Error(transport === 'stdio' ? 'A stdio server needs a command' : `An ${transport} server needs a URL`);
  const file = fileOf(files, scope);
  const data = read(file, files.isolated);
  const previous = entryOf(data, name);
  const entry: Entry = { ...previous, type: transport };
  if (transport === 'stdio') {
    Object.assign(entry, { command, args, cwd: cwd || undefined, env: secrets(entry.env, env) });
    delete entry.url;
    delete entry.headers;
  } else {
    Object.assign(entry, { url, headers: secrets(entry.headers, headers) });
    delete entry.command;
    delete entry.args;
    delete entry.cwd;
    delete entry.env;
  }
  if (entry.env && !Object.keys(entry.env).length) delete entry.env;
  if (entry.headers && !Object.keys(entry.headers).length) delete entry.headers;
  if (files.isolated) {
    if (entry.cwd === undefined) delete entry.cwd;
    if (entry.args === undefined) delete entry.args;
    if (!isDeepStrictEqual(previous, entry)) entry.enabled = false;
    data.enabledServers = without(data.enabledServers, name);
  }
  data.mcpServers = { ...data.mcpServers, [name]: entry };
  if (files.isolated) validateIsolated(data);
  write(file, data);
}

export function removeMcp(files: McpFiles, scope: McpScope, name: string) {
  const file = fileOf(files, scope);
  const data = read(file, files.isolated);
  if (!entryOf(data, name)) return;
  delete data.mcpServers![name];
  if (files.isolated) {
    data.enabledServers = without(data.enabledServers, name);
    data.disabledServers = without(data.disabledServers, name);
    return write(file, data);
  }
  write(file, data);
  // Drop the name from the user's lists, unless the other file still defines it.
  const other = scope === 'user' ? files.project : files.user;
  if (other && entryOf(read(other), name)) return;
  const user = read(files.user);
  if (!user.disabledServers?.includes(name) && !user.enabledServers?.includes(name)) return;
  write(files.user, { ...user, disabledServers: without(user.disabledServers, name), enabledServers: without(user.enabledServers, name) });
}

export function setMcpEnabled(files: McpFiles, scope: McpScope, name: string, enabled: boolean) {
  const file = fileOf(files, scope);
  const data = read(file, files.isolated);
  const entry = entryOf(data, name);
  if (!entry) throw new Error(`There is no server called ${name}`);
  entry.enabled = enabled;
  if (files.isolated) {
    data.enabledServers = without(data.enabledServers, name);
    if (enabled) data.disabledServers = without(data.disabledServers, name);
    return write(file, data);
  }
  write(file, data);
  // The user's lists outrank the entry: the one that says otherwise has to let go of the name.
  const user = read(files.user);
  const list = enabled ? 'disabledServers' : 'enabledServers';
  if (user[list]?.includes(name)) write(files.user, { ...user, [list]: without(user[list], name) });
}
