import { type ChildProcessWithoutNullStreams, execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { LOCAL_COMMANDS } from '../shared/commands.ts';
import type { CommandInfo, ModelInfo, ModelList, QuotaAccount, QuotaWindow } from '../shared/types.ts';
import { listAccounts, withKeys } from './accountAccess.ts';
import { identityOf, selects } from './accountPriority.ts';
import { FrameDecoder } from './frames.ts';
import { isExecutable } from './setup.ts';
import type { Frame, RawCommand } from './wire.ts';

const bunBin = (env: NodeJS.ProcessEnv, home: string) => env.BUN_INSTALL_BIN || join(env.BUN_INSTALL || join(home, '.bun'), 'bin');

/** Where omp and its tools are usually installed on macOS: bun, omp's installer, Homebrew. */
const macFolders = (env: NodeJS.ProcessEnv, home: string) => [bunBin(env, home), join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];

export function findOmp(configured: string, platform = process.platform, env = process.env, home = homedir()): string {
  if (configured) return configured;
  if (platform !== 'win32') {
    const folders = [env.PI_INSTALL_DIR, ...(env.PATH ?? '').split(delimiter), ...macFolders(env, home)];
    const folder = folders.find(folder => folder && isExecutable(join(folder, 'omp')));
    return folder ? join(folder, 'omp') : 'omp';
  }
  const installed = join(env.PI_INSTALL_DIR || join(env.LOCALAPPDATA ?? '', 'omp'), 'omp.exe');
  if (existsSync(installed)) return installed;
  // An install made while the app runs is not on the PATH it started with: look in bun's bin as well.
  const onPath = (env.PATH ?? '').split(delimiter).some(folder => folder && existsSync(join(folder, 'omp.exe')));
  const fromBun = join(bunBin(env, home), 'omp.exe');
  return !onPath && existsSync(fromBun) ? fromBun : 'omp.exe';
}

/** The login shell's PATH, then what `env` has, then the usual install folders. */
export function macPath(env: NodeJS.ProcessEnv, home: string, shellPath: string) {
  const folders = [...shellPath.split(':'), ...(env.PATH ?? '').split(':'), ...macFolders(env, home)];
  return [...new Set(folders.filter(Boolean))].join(':');
}

/**
 * A macOS app started from Finder or the Dock gets only the system folders on its PATH. This gives it, and so omp
 * and the tools omp runs, what a terminal has.
 */
export function adoptLoginPath() {
  let printed = '';
  try {
    // Interactive too: version managers set PATH in `.zshrc`. Such a shell ignores SIGTERM.
    printed = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', '/usr/bin/env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      killSignal: 'SIGKILL',
    });
  } catch {
    // A broken shell profile leaves the usual folders.
  }
  process.env.PATH = macPath(process.env, homedir(), /^PATH=(.*)$/m.exec(printed)?.[1] ?? '');
}

/** One omp RPC process. */
export class OmpClient {
  #child: ChildProcessWithoutNullStreams;
  #pending = new Map<string, PromiseWithResolvers<unknown>>();
  #nextId = 1;
  #stderr = '';
  #startupError = '';
  #ready = Promise.withResolvers<void>();
  /** Set once the process is gone; later requests fail with it. */
  #dead: Error | null = null;
  #onExit: (error: Error) => void;

  constructor(options: { omp: string; cwd: string; args: string[]; mode?: 'rpc' | 'rpc-ui'; env?: NodeJS.ProcessEnv; onFrame: (frame: Frame) => void; onExit: (error: Error) => void }) {
    if (!existsSync(options.cwd)) throw new Error(`Project folder not found: ${options.cwd}`);
    this.#onExit = options.onExit;
    this.#ready.promise.catch(() => {}); // `start` reports it; stopping before then must not crash.
    this.#child = spawn(options.omp, ['--mode', options.mode ?? 'rpc-ui', ...options.args], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      // Its own process group, which `kill` ends whole. Windows has `taskkill /T` for that.
      detached: process.platform !== 'win32',
    });

    let isReady = false;
    const decoder = new FrameDecoder(frame => {
      if (frame.type === 'ready') {
        isReady = true;
        this.#ready.resolve();
      } else if (frame.type === 'response') {
        const pending = this.#pending.get(frame.id);
        this.#pending.delete(frame.id);
        if (frame.success) pending?.resolve(frame.data);
        else pending?.reject(new Error(frame.error));
      } else {
        if (!isReady && frame.type === 'notice' && frame.level === 'error') this.#startupError = frame.message;
        options.onFrame(frame);
      }
    });
    this.#child.stdout.on('data', (data: Buffer) => {
      try {
        decoder.push(data);
      } catch (error) {
        // Killed first: should `onExit` throw, omp must not be left running.
        this.kill();
        this.#die(new Error('Lost the omp connection', { cause: error }));
      }
    });
    this.#child.stderr.on('data', data => {
      this.#stderr = (this.#stderr + data).slice(-2000);
    });
    this.#child.stdin.on('error', () => {}); // The exit handler reports a closed pipe.
    this.#child.on('error', (error: NodeJS.ErrnoException) => {
      this.#die(error.code === 'ENOENT' ? new Error(`omp was not found at "${options.omp}". Set its path in Settings.`) : error);
    });
    this.#child.on('close', code => {
      const detail = this.#startupError || this.#stderr.trim();
      this.#die(new Error(`omp exited (code ${code})${detail ? `: ${detail}` : ''}`));
    });
  }

  #die(error: Error) {
    if (this.#dead) return;
    this.#dead = error;
    this.#ready.reject(error);
    for (const { reject } of this.#pending.values()) reject(error);
    this.#pending.clear();
    this.#onExit(error);
  }

  async start() {
    await this.#ready.promise;
    await this.request({ type: 'negotiate_protocol', protocolVersion: 2 });
  }

  /** `T` is the command's documented response payload. */
  request<T = unknown>(command: { type: string; [key: string]: unknown }): Promise<T> {
    if (this.#dead) return Promise.reject(this.#dead);
    const id = `k${this.#nextId++}`;
    const pending = Promise.withResolvers<unknown>();
    this.#pending.set(id, pending);
    this.send({ id, ...command });
    return pending.promise as Promise<T>;
  }

  send(frame: object) {
    if (!this.#dead) this.#child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  /** Closes stdin so omp saves and exits, then kills the process tree if it has not. */
  async stop() {
    if (this.#dead) return;
    const child = this.#child;
    const closed = Promise.withResolvers<void>();
    child.once('close', () => closed.resolve());
    // A process omp left behind can hold its output open: what is not read shortly after the exit is dropped,
    // which lets `close` come.
    let drain: NodeJS.Timeout | undefined;
    const exited = () => {
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 1000);
    };
    if (child.exitCode != null || child.signalCode != null) exited();
    else child.once('exit', exited);
    child.stdin.end();
    const timer = setTimeout(() => this.kill(), 4000);
    await closed.promise;
    clearTimeout(timer);
    clearTimeout(drain);
    child.off('exit', exited);
  }

  kill() {
    const { pid, exitCode } = this.#child;
    if (!pid || exitCode !== null) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // The whole group is gone already.
    }
  }
}

interface OmpModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  thinking?: { efforts?: string[] };
  identity?: { class?: string; family?: string; revision?: string };
  cost?: ModelInfo['cost'];
}

/** One request to a throwaway omp process. */
async function query<T>(omp: string, cwd: string, args: string[], type: string) {
  const client = new OmpClient({ omp, cwd, args, onFrame: () => {}, onExit: () => {} });
  try {
    await client.start();
    return await client.request<T>({ type });
  } finally {
    void client.stop();
  }
}

const revisionOrder = new Intl.Collator('en', { numeric: true });

/** Provider releases first, then the same model under its maker (e.g. Codex → OpenAI). */
export function pickerModels(raw: OmpModel[], dates: Record<string, string>): ModelInfo[] {
  const latest = new Map<string, string>();
  const entries = raw.map(model => {
    const { provider, identity, cost } = model;
    const id = `${provider}/${model.id}`;
    const maker = identity?.class;
    const family = maker && identity?.family ? `${provider}/${maker}/${identity.family}` : '';
    const revision = identity?.revision ?? '';
    const makerId = maker && model.id.startsWith(`${maker}.`) ? model.id.slice(maker.length + 1) : model.id;
    const date = dates[id] ?? (maker ? dates[`${maker}/${makerId}`] : undefined);
    if (date && family && revisionOrder.compare(revision, latest.get(family) ?? '') > 0) latest.set(family, revision);
    const info: ModelInfo = { id, name: model.name ?? model.id, provider, thinking: model.reasoning ? (model.thinking?.efforts ?? []) : [], date };
    // omp also returns an all-zero cost for unknown pricing.
    if (cost && Number.isFinite(cost.input) && Number.isFinite(cost.output) && cost.input >= 0 && cost.output >= 0 && (cost.input || cost.output)) {
      info.cost = { input: cost.input, output: cost.output };
    }
    return { info, family, revision, rank: date ?? '' };
  });
  // A new revision can reach omp before the next bundled snapshot. Never invent a date for it.
  for (const entry of entries) {
    if (entry.rank) continue;
    const known = latest.get(entry.family);
    if (known && revisionOrder.compare(entry.revision, known) > 0) entry.rank = 'new';
  }
  entries.sort((a, b) => a.info.provider.localeCompare(b.info.provider) || b.rank.localeCompare(a.rank) || revisionOrder.compare(b.revision, a.revision));
  return entries.map(entry => entry.info);
}

export async function listModels(omp: string, cwd: string, dates: Record<string, string> = {}): Promise<ModelList> {
  const data = await query<{ models: OmpModel[] }>(omp, cwd, ['--no-session', '--no-extensions'], 'get_available_models');
  return { models: pickerModels(data.models, dates) };
}

/** The built-ins a worker executes; omp hands it every other one as plain text (verified with omp 19.8). */
const WORKER_BUILTINS = new Set(
  'usage context stats tools jobs todo session model effort slow fast advisor sampling dirs retry switch skillful extended-context export trace dump changelog rename reload'.split(' '),
);

/** RPC commands not listed by omp. */
const RPC_COMMANDS: CommandInfo[] = [
  { name: 'clear', description: 'Clear the conversation and keep the session', source: 'builtin', worker: false },
  { name: 'btw', description: 'Ask a side question that stays out of the conversation', source: 'builtin', input: { hint: '<question>' }, worker: false },
  { name: 'isolated', description: 'Start an isolated worker', source: 'builtin', input: { hint: '<task>' }, worker: false },
];

export function toCommands(raw: RawCommand[]): CommandInfo[] {
  const commands = raw.map(({ name, aliases, description, source, input, subcommands }): CommandInfo => ({
    name,
    aliases,
    description,
    source,
    input: input && { hint: input.hint },
    subcommands: subcommands?.map(sub => ({ name: sub.name, description: sub.description })),
    // `/mcp` is not one of them, but Arkride runs it for a worker: the servers are the whole session's.
    worker: source !== 'builtin' || WORKER_BUILTINS.has(name) || name === 'mcp',
  }));
  // One of omp's own with the same name or alias wins.
  const names = (command: CommandInfo) => [command.name, ...(command.aliases ?? [])];
  const taken = new Set(commands.flatMap(names));
  return [...commands, ...[...RPC_COMMANDS, ...LOCAL_COMMANDS].filter(extra => !names(extra).some(name => taken.has(name)))];
}

/** The parts of `omp usage --json` that Arkride reads; any of them may be missing. */
interface UsageReport {
  provider?: string;
  fetchedAt?: number;
  limits?: {
    id?: string;
    label?: string;
    scope?: { windowId?: string; shared?: boolean };
    window?: { id?: string; resetsAt?: number };
    amount?: { usedFraction?: number; remainingFraction?: number };
  }[];
  metadata?: { email?: string; planType?: string; subscriptionPlan?: string; credentialId?: string | number; accountId?: string; projectId?: string; orgId?: string };
}

export function parseQuota(json: string): QuotaAccount[] {
  const { reports = [], accountsWithoutUsage = [] } = JSON.parse(json) as {
    reports?: UsageReport[];
    accountsWithoutUsage?: (NonNullable<UsageReport['metadata']> & { provider?: string; type?: string; usageAuthRejected?: number })[];
  };
  const reported = reports.map(({ provider = 'unknown', fetchedAt = 0, limits = [], metadata = {} }) => ({ provider, fetchedAt, limits, metadata, identity: identityOf(metadata) }));
  // Signed-in OAuth accounts omp has no figures for; anonymous ones and API keys cannot be chosen.
  const silent = accountsWithoutUsage.flatMap(account => {
    const { provider = 'unknown', type, usageAuthRejected } = account;
    const identity = identityOf(account);
    if (type !== 'oauth' || !identity) return [];
    // omp lists an account whose sign-in the usage endpoint refused even while it still has a cached report of it.
    const cached =
      usageAuthRejected !== undefined && reported.some(report => report.provider === provider && report.identity && selects(identity, report.identity) && selects(report.identity, identity));
    return cached ? [] : [{ provider, fetchedAt: 0, limits: [] as NonNullable<UsageReport['limits']>, metadata: account, identity }];
  });
  const signedIn = [...reported, ...silent];
  const ids = new Set<string>();
  return signedIn.flatMap(({ provider, fetchedAt, limits, metadata, identity }, index) => {
    const found = limits.flatMap(({ id = '', label, scope, window, amount }) => {
      const left = amount?.remainingFraction ?? (amount?.usedFraction === undefined ? undefined : 1 - amount.usedFraction);
      if (left === undefined) return [];
      const name = scope?.windowId ?? window?.id ?? label ?? id;
      return [{ id: id || name, name, shared: scope?.shared === true, left: Math.min(1, Math.max(0, left)), resetsAt: window?.resetsAt }];
    });
    if (!found.length && !identity) return [];
    const windows = found.map(({ id, name, shared, left, resetsAt }): QuotaWindow => {
      // A window of one model, or two with the same name: the rest of the limit id tells them apart.
      const plain = shared && found.filter(other => other.name === name).length === 1;
      const label = plain
        ? name
        : [
            name,
            ...id
              .split(':')
              .slice(1)
              .filter(part => part !== name),
          ].join(' ');
      return { id, label, left, ...(shared && { shared }), ...(resetsAt !== undefined && { resetsAt }) };
    });
    // An identity that selects two of the signed-in accounts names neither.
    const unique = identity && signedIn.filter(other => other.provider === provider && other.identity && selects(identity, other.identity)).length === 1;
    // By identity where there is one, so an id does not move to another account when omp lists them in another order.
    let id = `${provider}:${metadata.credentialId ?? (identity ? Object.values(identity).join(':') : index)}`;
    if (ids.has(id)) id = `${id}:${index}`;
    ids.add(id);
    const plan = metadata.subscriptionPlan ?? metadata.planType;
    const { email } = metadata;
    return [{ id, provider, ...(plan && { plan }), ...(email && { email }), ...(unique && { identity }), windows, fetchedAt: windows.length ? fetchedAt : 0 }];
  });
}

export async function readQuota(omp: string, cwd: string): Promise<QuotaAccount[]> {
  // Without the second list the quota still shows; the accounts just cannot be turned off.
  const [{ stdout }, listed] = await Promise.all([
    promisify(execFile)(omp, ['usage', '--json'], { cwd, windowsHide: true, timeout: 30_000, maxBuffer: 16 << 20 }),
    listAccounts(omp, cwd).catch(() => []),
  ]);
  return withKeys(parseQuota(stdout), listed);
}

export async function listCommands(omp: string, cwd: string): Promise<CommandInfo[]> {
  const data = await query<{ commands: RawCommand[] }>(omp, cwd, ['--no-session'], 'get_available_commands');
  return toCommands(data.commands);
}
