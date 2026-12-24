import { spawn } from 'node:child_process';
import { basename } from 'node:path';

/** Runs git, handing its output over as it arrives, so no listing is ever held whole. */
function git(cwd: string, args: string[], read: (chunk: Buffer) => void) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const child = spawn('git', args, {
    cwd,
    windowsHide: true,
    timeout: 5000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', read);
  child.on('error', reject);
  child.on('close', code => (code === 0 ? resolve() : reject(new Error(`git ${args[0]} failed`))));
  return promise;
}

/** How many paths `git ls-files` lists, each once however many merge stages it has. */
async function countFiles(cwd: string, args: string[]) {
  let count = 0;
  await git(cwd, ['ls-files', '-z', '--deduplicate', ...args], chunk => {
    for (let at = chunk.indexOf(0); at !== -1; at = chunk.indexOf(0, at + 1)) count++;
  });
  return count;
}

/** The top folder of the working tree holding `cwd`; rejects outside one. */
export async function repoRoot(cwd: string) {
  const chunks: Buffer[] = [];
  await git(cwd, ['rev-parse', '--show-toplevel'], chunk => chunks.push(chunk));
  // Only git's newline: a directory name may itself end in a space.
  return Buffer.concat(chunks).toString().replace(/\n$/, '');
}

/**
 * Names the repository holding `cwd` and counts its files: tracked ones still on disk, and untracked ones that are not
 * ignored. Null outside a working tree, or when git fails or takes too long.
 */
export async function repoStats(cwd: string): Promise<{ name: string; fileCount: number } | null> {
  try {
    const root = await repoRoot(cwd);
    // `ls-files` lists from where it runs, so both run at the root.
    const [listed, deleted] = await Promise.all([countFiles(root, ['--cached', '--others', '--exclude-standard']), countFiles(root, ['--deleted'])]);
    return { name: basename(root), fileCount: listed - deleted };
  } catch {
    return null;
  }
}
