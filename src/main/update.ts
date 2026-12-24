import { exec, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { UpdateState } from '../shared/types.ts';

/** `dist/build.json`, written last by `npm run build`, and `release/build.json`, written last by `npm run dist`. */
export interface BuildStamp {
  /** When the build started, epoch ms. */
  builtAt: number;
  /** In `dist`: the checkout the app was built from, and where `npm run dist` puts its installers. */
  repo?: string;
  release?: string;
  /** In `release`. */
  setup?: string;
  portable?: string;
}

export type UpdateMode = UpdateState['mode'];

/** A missing or half-written stamp is no stamp. */
export function readStamp(file: string): BuildStamp | null {
  try {
    const stamp = JSON.parse(readFileSync(file, 'utf8')) as BuildStamp;
    return typeof stamp.builtAt === 'number' ? stamp : null;
  } catch {
    return null;
  }
}

/**
 * The portable exe unpacks into the temporary folder. Its variables alone prove nothing:
 * whatever a portable Arkride starts inherits them, an installed or rebuilt Arkride included.
 */
export function updateMode(packaged: boolean, exe: string, env: NodeJS.ProcessEnv): UpdateMode {
  if (!packaged) return 'source';
  return env.PORTABLE_EXECUTABLE_FILE && !relative(tmpdir(), exe).startsWith('..') ? 'portable' : 'installed';
}

/**
 * The build newer than the running one that this kind of install can switch to, if there is one.
 * A public build's stamp names no folder to look in, so it has none.
 */
export function newerBuild(own: BuildStamp | null, mode: UpdateMode): BuildStamp | null {
  const file = mode === 'source' ? own?.repo && join(own.repo, 'dist', 'build.json') : own?.release && join(own.release, 'build.json');
  if (!file) return null;
  const found = readStamp(file);
  if (!found || found.builtAt <= own!.builtAt) return null;
  const artifact = mode === 'installed' ? found.setup : found.portable;
  return mode === 'source' || (artifact && existsSync(artifact)) ? found : null;
}

/** What `npm run build` reads besides `src`. */
const BUILD_FILES = ['package.json', 'scripts/modelDates.mjs', 'vite.config.ts', 'tsconfig.json'];

/**
 * In source mode, whether the code was changed after the latest build. Folders count too:
 * a deleted or renamed file shows only in the time of the folder that held it.
 */
export async function codeChanged(own: BuildStamp | null, mode: UpdateMode): Promise<boolean> {
  if (mode !== 'source' || !own?.repo) return false;
  const { repo } = own;
  const since = (newerBuild(own, mode) ?? own).builtAt;
  const src = join(repo, 'src');
  const inSrc = await readdir(src, { recursive: true }).catch(() => []);
  const paths = [src, ...inSrc.map(name => join(src, name)), ...BUILD_FILES.map(name => join(repo, name))];
  // Gone since it was listed: the folder's time tells.
  const newer = await Promise.all(
    paths.map(path =>
      stat(path).then(
        info => info.mtimeMs > since,
        () => false,
      ),
    ),
  );
  return newer.includes(true);
}

/** `npm run build` in the checkout; rejects with the end of what it printed when that fails. */
export async function rebuild(repo: string) {
  // npm is a .cmd on Windows, which only a shell can run.
  await promisify(exec)('npm run build', { cwd: repo, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).catch((error: Error & { stdout?: string; stderr?: string }) => {
    // stdout is mostly the list of files built; errors go to stderr.
    const lines = stripVTControlCharacters(error.stderr?.trim() ? error.stderr : (error.stdout ?? ''))
      .split(/\r?\n/)
      // Stack frames of the build tool would push its message out.
      .filter(line => line.trim() && !/^\s+at /.test(line));
    // esbuild's launcher follows its own message with Node's crash report.
    const crash = lines.findIndex(line => /^node:\w+:\d+$/.test(line));
    if (crash > 0) lines.length = crash;
    throw new Error(`The build failed:\n${lines.length ? lines.slice(-20).join('\n') : error.message}`);
  });
}

/** Starts a program that outlives this one; rejects when it cannot be started. */
function launch(file: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.startsWith('PORTABLE_EXECUTABLE_')) delete env[key];
  const { promise, resolve: started, reject } = Promise.withResolvers<void>();
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.once('error', reject);
  child.once('spawn', () => {
    child.unref();
    started();
  });
  return promise;
}

/**
 * Waits for the app and the portable launcher around it to end, puts the new exe in place and starts it.
 * Should the swap fail, this starts the old one again.
 */
const PORTABLE_SWAP = `
$target = $env:ARKRIDE_UPDATE_TARGET
$next = $env:ARKRIDE_UPDATE_NEXT
Wait-Process -Id ($env:ARKRIDE_UPDATE_WAIT -split ',') -ErrorAction SilentlyContinue
if ($next) {
  foreach ($try in 1..150) {
    try { Move-Item -LiteralPath $next -Destination $target -Force -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 200 }
  }
}
Remove-Item Env:ARKRIDE_UPDATE_TARGET, Env:ARKRIDE_UPDATE_NEXT, Env:ARKRIDE_UPDATE_WAIT -ErrorAction SilentlyContinue
Start-Process -FilePath $target
`;

/**
 * Switches to `found`; the caller quits once this resolves. A rejection leaves the app as it is.
 * `stop` ends the omp processes, whose sessions resume in the new build.
 */
export async function installUpdate(found: BuildStamp, mode: UpdateMode, stop: () => Promise<unknown>, relaunch: () => void) {
  if (mode === 'source') {
    await stop();
    relaunch();
  } else if (mode === 'installed' && process.platform === 'darwin') {
    // An unsigned app is not replaced in place: the disk image opens, for the user to drag the new app over this one.
    await launch('/usr/bin/open', [found.setup!]);
    await stop();
  } else if (mode === 'installed') {
    await stop();
    // What electron-updater passes: silent, over the existing install, and start the app afterwards.
    await launch(found.setup!, ['--updated', '/S', '--force-run']);
  } else {
    const target = process.env.PORTABLE_EXECUTABLE_FILE!;
    let next = '';
    if (resolve(found.portable!).toLowerCase() !== resolve(target).toLowerCase()) {
      // Copied now, while a failure can still be shown; only the rename waits for the exit.
      next = `${target}.new`;
      await copyFile(found.portable!, next).catch(async error => {
        await rm(next, { force: true });
        throw new Error(`The new build could not be copied next to ${target}: ${(error as Error).message}`);
      });
    }
    await launch('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PORTABLE_SWAP], {
      ARKRIDE_UPDATE_TARGET: target,
      ARKRIDE_UPDATE_NEXT: next,
      // The parent is the launcher, which holds the exe open and deletes the unpacked app when it ends.
      ARKRIDE_UPDATE_WAIT: `${process.pid},${process.ppid}`,
    });
    await stop();
  }
}
