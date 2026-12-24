import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { McpScope, McpServer, McpServerInput, McpTransport } from '../shared/types.ts';

/** omp's own `mcp.json` files; `project` is missing when no project is open. */
export interface McpFiles {
  user: string;
  project?: string;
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

function read(file: string): McpFile {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as McpFile;
  } catch (error) {
    throw new Error(`${file} could not be read: ${(error as Error).message}`);
  }
}

function write(file: string, data: McpFile) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.new`;
  writeFileSync(next, `${JSON.stringify({ $schema: SCHEMA, ...data }, null, 2)}\n`);
  renameSync(next, file);
}

function fileOf(files: McpFiles, scope: McpScope) {
  const file = files[scope];
  if (!file) throw new Error('Open a project to change its MCP servers');
  return file;
}

function entryOf(data: McpFile, name: string) {
  return data.mcpServers && Object.hasOwn(data.mcpServers, name) ? data.mcpServers[name] : undefined;
}

const without = (list: string[] | undefined, name: string) => list?.filter(entry => entry !== name);

export function listMcp(files: McpFiles): McpServer[] {
  const user = read(files.user);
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
      enabled: !denied.has(name) && (enabled !== false || allowed.has(name)),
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
  const data = read(file);
  const entry: Entry = { ...entryOf(data, name), type: transport };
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
  write(file, { ...data, mcpServers: { ...data.mcpServers, [name]: entry } });
}

export function removeMcp(files: McpFiles, scope: McpScope, name: string) {
  const file = fileOf(files, scope);
  const data = read(file);
  if (!entryOf(data, name)) return;
  delete data.mcpServers![name];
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
  const data = read(file);
  const entry = entryOf(data, name);
  if (!entry) throw new Error(`There is no server called ${name}`);
  entry.enabled = enabled;
  write(file, data);
  // The user's lists outrank the entry: the one that says otherwise has to let go of the name.
  const user = read(files.user);
  const list = enabled ? 'disabledServers' : 'enabledServers';
  if (user[list]?.includes(name)) write(files.user, { ...user, [list]: without(user[list], name) });
}
