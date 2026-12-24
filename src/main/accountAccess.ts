/**
 * Which signed-in accounts Arkride's sessions may use, and the models they swap to when one provider's run out.
 * Turning an account off changes nothing in omp: each session is restricted to the accounts left on.
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { ModelChoice, QuotaAccount, Settings } from '../shared/types.ts';
import { providerOf } from '../shared/workerChoices.ts';

export interface ListedAccount {
  provider: string;
  identityKey: string;
}

/** Never quotes what omp printed: it names the accounts. */
export async function listAccounts(omp: string, cwd: string): Promise<ListedAccount[]> {
  try {
    const { stdout } = await promisify(execFile)(omp, ['usage', 'accounts', '--json'], { cwd, windowsHide: true, timeout: 30_000 });
    const { accounts } = JSON.parse(stdout) as { accounts: ListedAccount[] };
    return accounts.filter(account => typeof account.provider === 'string' && typeof account.identityKey === 'string');
  } catch {
    throw new Error('Could not list the accounts omp is signed in to (`omp usage accounts --json`).');
  }
}

const PARTS: Record<string, keyof NonNullable<QuotaAccount['identity']>> = { email: 'email', account: 'accountId', project: 'projectId', org: 'orgId' };

/** Whether every part of omp's identity key, such as `email:a@b.c|org:1`, is the account's. */
function isKeyOf(key: string, identity: NonNullable<QuotaAccount['identity']>) {
  return key.split('|').every(part => {
    const at = part.indexOf(':');
    const field = PARTS[part.slice(0, at)];
    const own = field && identity[field];
    const value = part.slice(at + 1);
    return !!own && (field === 'email' ? own.toLowerCase() === value.toLowerCase() : own === value);
  });
}

/** Gives each account its omp key, where exactly one key fits it and that key fits no other account. */
export function withKeys(accounts: QuotaAccount[], listed: ListedAccount[]): QuotaAccount[] {
  return accounts.map(account => {
    const { provider, identity } = account;
    if (!identity) return account;
    const [match, ...more] = listed.filter(entry => entry.provider === provider && isKeyOf(entry.identityKey, identity));
    if (!match || more.length) return account;
    const shared = accounts.some(other => other !== account && other.provider === provider && other.identity && isKeyOf(match.identityKey, other.identity));
    return shared ? account : { ...account, key: match.identityKey };
  });
}

/** `disabled` with one account turned on or off; a provider with none off is dropped. */
export function toggled(disabled: Settings['disabledAccounts'], provider: string, key: string, enabled: boolean) {
  const next = { ...disabled };
  const keys = (next[provider] ?? []).filter(other => other !== key);
  if (!enabled) keys.push(key);
  if (keys.length) next[provider] = keys;
  else delete next[provider];
  return next;
}

/** By provider with a listed account turned off, the keys a session may use. An empty list allows none. */
export function allowedAccounts(listed: ListedAccount[], disabled: NonNullable<Settings['disabledAccounts']>) {
  const allowed: Record<string, string[]> = {};
  for (const [provider, off] of Object.entries(disabled)) {
    const keys = listed.filter(entry => entry.provider === provider).map(entry => entry.identityKey);
    if (keys.some(key => off.includes(key))) allowed[provider] = keys.filter(key => !off.includes(key));
  }
  return allowed;
}

/**
 * Restricts every session, main or worker, before its first request. The advisor asks under an id of its own.
 * omp carries on when an extension throws, so a failure ends the process rather than leave a session unrestricted.
 */
const extension = (allowed: Record<string, string[]>) => `const ALLOWED = ${JSON.stringify(allowed)};
const EVENTS = ['session_start', 'session_switch', 'session_branch', 'session_tree', 'before_agent_start', 'turn_start', 'session_before_compact'];

export default function (pi) {
  const restricted = new Set();
  const restrict = (_event, ctx) => {
    try {
      const id = ctx.sessionManager.getSessionId();
      if (restricted.has(id)) return;
      for (const [provider, keys] of Object.entries(ALLOWED)) {
        for (const session of [id, id + '-advisor']) ctx.modelRegistry.authStorage.sessions.restrict(provider, session, keys);
      }
      restricted.add(id);
    } catch (error) {
      process.stderr.write('Arkride could not keep the turned-off accounts out, so omp was stopped: ' + error.message + '\\n');
      process.exit(1);
    }
  };
  for (const event of EVENTS) pi.on(event, restrict);
}
`;

/** Writes the extension for `allowed` and returns omp's arguments for it; nothing when no account is off. */
export function accessArgs(file: string, allowed: Record<string, string[]>) {
  if (!Object.keys(allowed).length) return [];
  writeFileSync(file, extension(allowed));
  return ['-e', file];
}

/** The same restriction by agent name, which also covers a task agent's side requests. */
export function agentPools(allowed: Record<string, string[]>, agents: string[]) {
  return Object.keys(allowed).length ? Object.fromEntries(agents.map(agent => [agent, allowed])) : undefined;
}

/** The fallback models as saved: well-formed ones only, the first of each provider. */
export function cleanFallbacks(value: unknown): ModelChoice[] {
  if (!Array.isArray(value)) return [];
  const providers = new Set<string>();
  return value.flatMap((entry: Partial<ModelChoice> | null) => {
    const { model, thinking } = entry ?? {};
    if (typeof model !== 'string' || typeof thinking !== 'string' || !providerOf(model) || model.endsWith('/') || providers.has(providerOf(model))) return [];
    providers.add(providerOf(model));
    return [{ model, thinking }];
  });
}

/** The chains the user set up in omp. */
export async function userChains(omp: string, cwd: string): Promise<Record<string, unknown>> {
  try {
    const { stdout } = await promisify(execFile)(omp, ['config', 'get', 'retry.fallbackChains', '--json'], { cwd, windowsHide: true, timeout: 30_000 });
    return (JSON.parse(stdout) as { value?: Record<string, unknown> }).value ?? {};
  } catch {
    throw new Error('Could not read the fallback chains omp is set up with (`omp config get retry.fallbackChains`), so the models to swap to cannot be added.');
  }
}

/**
 * The overlay's `retry`: for each provider, `provider/*` to the models set for the other providers, in order.
 * `fallbacks` are `provider/id[:level]` selectors. A provider whose accounts are all off is not swapped to, and a
 * chain the user has under the same key stays theirs. Nothing to add means no `retry` at all.
 */
export function retryOverlay(fallbacks: string[], providers: string[], allowed: Record<string, string[]>, own: Record<string, unknown>) {
  const targets = fallbacks.filter(model => allowed[providerOf(model)]?.length !== 0);
  const chains: Record<string, string[]> = {};
  for (const provider of new Set([...providers, ...fallbacks.map(providerOf)])) {
    const others = targets.filter(model => providerOf(model) !== provider);
    if (others.length && !Object.hasOwn(own, `${provider}/*`)) chains[`${provider}/*`] = others;
  }
  if (!Object.keys(chains).length) return undefined;
  // `auto`: nothing may wait on a question about which model to go on with.
  return { modelFallback: true, fallbackOn: 'usage-limit', fallbackRevertPolicy: 'cooldown-expiry', usageReservePolicy: 'auto', fallbackChains: chains };
}
