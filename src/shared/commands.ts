import type { CommandInfo } from './types.ts';

/** omp's terminal-only commands that are worth running: each opens omp in a terminal window. */
export const TERMINAL_COMMANDS = ['settings', 'agents', 'extensions', 'skills', 'login', 'logout', 'secrets', 'setup'] as const;
export type TerminalCommand = (typeof TERMINAL_COMMANDS)[number];

/** Commands Arkride answers itself. */
export type ArkrideCommand = 'new' | 'resume' | 'delete' | 'fork' | 'copy' | 'open' | 'queue' | 'hotkeys' | 'exit' | 'advisor-configure' | 'isolated';

export const isolatedCommand = /^\/isolated(?::(\S*))?(?=\s|$)/i;

const own = (name: ArkrideCommand, description: string, extra?: Partial<CommandInfo>): CommandInfo => ({
  name,
  description,
  source: 'arkride',
  worker: true,
  ...extra,
});

const inTerminal = (name: TerminalCommand, description: string): CommandInfo => ({
  name,
  description: `${description}, in a terminal window`,
  source: 'terminal',
  worker: true,
});

/** Listed next to omp's own. */
export const LOCAL_COMMANDS: CommandInfo[] = [
  own('new', 'Start a new session'),
  own('resume', 'Open an earlier session'),
  own('delete', 'Delete this session'),
  own('fork', 'Copy this session into a new one'),
  own('copy', "Copy the agent's last answer"),
  own('open', 'Open a link'),
  own('queue', 'Send a message once the current work is done', { input: { hint: '<message>' } }),
  own('hotkeys', 'Show the keyboard shortcuts'),
  own('exit', 'Quit Arkride', { aliases: ['quit'] }),
  inTerminal('settings', "Change omp's own settings"),
  inTerminal('agents', "Manage omp's agents"),
  inTerminal('extensions', "Manage omp's extensions"),
  inTerminal('skills', "Manage omp's skills"),
  inTerminal('login', 'Sign in to a model provider'),
  inTerminal('logout', 'Sign out of a model provider'),
  inTerminal('secrets', "Manage omp's secrets"),
  inTerminal('setup', "Run omp's setup"),
];

const FORK = '/fork copies the whole session.';
const NONE = 'This needs omp in a terminal; Arkride has no use for it.';

/** Terminal-only commands without a use here: name -> one sentence saying why or what to use instead. */
export const UNAVAILABLE: Record<string, string> = {
  branch: `Arkride has no session tree; ${FORK}`,
  tree: `Arkride has no session tree; ${FORK}`,
  collab: NONE,
  join: NONE,
  leave: NONE,
  live: NONE,
  record: NONE,
  pause: 'Use the Stop buttons to stop the orchestrator or a worker.',
  git: NONE,
  hub: 'The workers are in the Workers view.',
  local: NONE,
  'plan-review': NONE,
  precise: NONE,
  vibe: NONE,
  schedule: NONE,
  tan: NONE,
  omfg: NONE,
  cleanse: NONE,
  debug: NONE,
  restart: 'Arkride restarts omp itself when needed.',
};

/** Whether a message can carry files and pictures: plain text, a skill, or a command that hands its arguments to the model. */
export function takesAttachments(text: string, commands: CommandInfo[]): boolean {
  if (isolatedCommand.test(text.trimStart())) return false;
  const word = /^\/(\S+)/.exec(text)?.[1];
  if (word === undefined) return true;
  // A listed name can hold a colon; else the name ends at one, as in omp.
  const name = word.split(':', 1)[0]!;
  if (name === 'skill') return true;
  // What `/queue` sends on decides.
  if (name === 'queue') return takesAttachments(text.slice('/queue'.length).replace(/^[\s:]+/, ''), commands);
  const find = (list: CommandInfo[], wanted: string) => list.find(command => command.name === wanted || command.aliases?.includes(wanted));
  const listed = find(commands, word) ?? find(commands, name) ?? find(LOCAL_COMMANDS, name);
  // The session answers these itself, even before the list is loaded.
  if (!listed) return !['clear', 'btw', 'mcp'].includes(name);
  return !['builtin', 'arkride', 'terminal'].includes(listed.source);
}

export type Route = { kind: 'omp' } | { kind: 'arkride'; name: ArkrideCommand; args: string } | { kind: 'terminal'; name: TerminalCommand } | { kind: 'unavailable'; reason: string };

/** `commands` is the project's list, or undefined before it is loaded (then LOCAL_COMMANDS decides). */
export function routeCommand(text: string, commands: CommandInfo[] | undefined): Route {
  // This dispatch is reserved even if a project command claims the same name.
  const isolated = isolatedCommand.exec(text.trimStart());
  if (isolated) return { kind: 'arkride', name: 'isolated', args: isolated.input.slice(isolated[0].length).trim() };
  // As in omp, the name ends at whitespace or a colon.
  const match = /^\/([^\s:]+)(?:[\s:]+|$)/.exec(text);
  if (!match) return { kind: 'omp' };
  const name = match[1]!;
  const args = text.slice(match[0].length).trim();
  if (name === 'advisor' && args === 'configure') return { kind: 'arkride', name: 'advisor-configure', args: '' };
  const listed = (commands ?? LOCAL_COMMANDS).find(command => command.name === name || command.aliases?.includes(name));
  if (listed?.source === 'arkride') return { kind: 'arkride', name: listed.name as ArkrideCommand, args };
  if (listed?.source === 'terminal') return { kind: 'terminal', name: listed.name as TerminalCommand };
  if (!listed && Object.hasOwn(UNAVAILABLE, name)) return { kind: 'unavailable', reason: UNAVAILABLE[name]! };
  return { kind: 'omp' };
}
