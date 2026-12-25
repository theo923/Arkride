import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { TerminalCommand } from '../shared/commands.ts';
import type { SetupState } from '../shared/types.ts';

/** Whether there is a program to run at `omp`, a path or a name on PATH. */
function exists(omp: string) {
  if (isAbsolute(omp) || /[\\/]/.test(omp)) return existsSync(omp);
  return (process.env.PATH ?? '').split(delimiter).some(folder => folder && existsSync(join(folder, omp)));
}

/**
 * What the user still has to do before omp can work. Only the two known states count: any other failure to
 * list models is left to the app, which shows it.
 */
export async function setupState(omp: string, models: () => Promise<unknown[]>): Promise<SetupState> {
  if (!exists(omp)) return 'install';
  try {
    return (await models()).length ? 'ready' : 'provider';
  } catch (error) {
    // omp does not start at all when no provider has credentials.
    return (error as Error).message.includes('No default model selected') ? 'provider' : 'ready';
  }
}

const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Closes the script's own window once its shell is gone. Terminal does this to itself, so no permission is asked;
 * detached from the window's tty, or Terminal would ask whether to end it.
 */
const CLOSE_WINDOW = `tty=$(tty)
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /usr/bin/osascript -e 'delay 1' -e "tell application \\"Terminal\\" to close (every window whose tty of selected tab is \\"$tty\\")" </dev/null >/dev/null 2>&1 &`;

const WAIT_FOR_RETURN = "printf '\\n'\nread -r -p 'Press Return or close this window to go back to Arkride. '";

/** What the macOS Terminal window runs. It creates `marker` when it ends, by closing the window too. */
export function terminalScript(command: string, marker: string, closeOnExit = false) {
  return `#!/bin/bash -l
marker=${shellQuote(marker)}
trap ': > "$marker"' EXIT
trap exit HUP
${command}
${closeOnExit ? CLOSE_WINDOW : WAIT_FOR_RETURN}
`;
}

/** Terminal runs a `.command` file it is asked to open, which needs no permission to control other apps. */
function openMacTerminal(command: string, closed: () => void, closeOnExit: boolean) {
  const folder = mkdtempSync(join(tmpdir(), 'arkride-setup-'));
  const marker = join(folder, 'done');
  const script = join(folder, 'Arkride.command');
  writeFileSync(script, terminalScript(command, marker, closeOnExit), { mode: 0o755 });
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    watcher.close();
    rmSync(folder, { recursive: true, force: true });
    closed();
  };
  const watcher = watch(folder, () => {
    if (existsSync(marker)) end();
  });
  // `open` returns at once; only its failure ends the wait here.
  spawn('/usr/bin/open', ['-a', 'Terminal', script], { stdio: 'ignore' })
    .on('error', end)
    .on('exit', code => {
      if (code) end();
    });
}

/** Keep setup output visible until dismissed. Closing the terminal makes Arkride recheck omp. */
export function openTerminal(command: string, closed: () => void, closeOnExit = false) {
  if (process.platform === 'darwin') return openMacTerminal(command, closed, closeOnExit);
  if (process.platform === 'linux') {
    const script = closeOnExit ? command : `${command}\n${WAIT_FOR_RETURN}`;
    const child = spawn('xterm', ['-fa', 'DejaVu Sans Mono', '-fs', '12', '-bg', 'black', '-fg', 'white', '-e', '/bin/bash', '-c', script], { stdio: 'ignore' });
    child.on('error', closed);
    child.on('exit', closed);
    return;
  }
  // `start /wait` gives the window a console of its own and ends with it. The command holds no double quote.
  const child = spawn('cmd.exe', [`/d /c start "Arkride" /wait powershell.exe -NoProfile ${closeOnExit ? '' : '-NoExit '}-Command "${command}"`], {
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.on('error', closed);
  child.on('exit', closed);
}

/** PowerShell also ends a single-quoted string at a typographic quote. */
const powershellQuote = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

export const loginCommand = (omp: string, platform = process.platform) => (platform === 'win32' ? `& ${powershellQuote(omp)} login` : `${shellQuote(omp)} login`);

/**
 * What a terminal window runs in `project` for one of omp's terminal-only commands. omp would send a command given
 * as its argument to the model, so an extension written into `folder` puts it in the editor, ready for Enter.
 */
export function ompCommand(omp: string, command: TerminalCommand, project: string, folder: string, platform = process.platform) {
  const windows = platform === 'win32';
  const quote = windows ? powershellQuote : shellQuote;
  const enter = windows ? `Set-Location -LiteralPath ${quote(project)};` : `cd -- ${quote(project)} &&`;
  if (command === 'login') return { script: `${enter} ${loginCommand(omp, platform)}`, closeOnExit: false };
  const extension = join(folder, `open-${command}.ts`);
  writeFileSync(
    extension,
    `export default function (pi) {
  pi.on('session_start', (_event, ctx) => ctx.ui.setEditorText(${JSON.stringify(`/${command}`)}));
}
`,
  );
  return { script: `${enter} ${windows ? '& ' : ''}${quote(omp)} --no-session -e ${quote(extension)}`, closeOnExit: true };
}
