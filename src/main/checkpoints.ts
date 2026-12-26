import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile, chmod, realpath } from 'node:fs/promises';
import { dirname, join, relative, isAbsolute, sep } from 'node:path';
import { promisify } from 'node:util';
import type { CheckpointInfo, CheckpointComparison } from '../shared/workspaceTools.ts';

const execute = promisify(execFile);
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const digest = /^[a-f0-9]{64}$/;
interface Entry {
  path: string;
  hash: string;
  mode: number;
  bytes: number;
}
interface Checkpoint {
  id: string;
  name: string;
  at: number;
  files: Entry[];
}
const summary = ({ id, name, at, files }: Checkpoint) => ({ id, name, at, count: files.length });
const stale = () => new Error('Files changed. Compare the checkpoint again before restoring.');

function parts(path: string) {
  const segments = path.split('/');
  if (
    segments.some(
      part =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[:\\\0]/.test(part) ||
        /^\.git$/i.test(part) ||
        (process.platform === 'win32' && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))),
    )
  )
    throw new Error(`Unsafe checkpoint path: ${path}`);
  return segments;
}

async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}

/** Validate each ancestor even when the file itself has disappeared. */
async function inspect(root: string, path: string) {
  let current = root;
  const names = parts(path);
  for (const [index, name] of names.entries()) {
    current = join(current, name);
    const info = await stat(current);
    if (!info) return;
    if (info.isSymbolicLink() || (index === names.length - 1 ? !info.isFile() : !info.isDirectory())) throw new Error(`Cannot checkpoint a link, repository or special file: ${path}`);
    if (index === names.length - 1) return info;
  }
}

async function paths(root: string, folder: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[key];
  const git = async (...args: string[]) => (await execute('git', args, { cwd: root, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' })).stdout;
  let args: string[] = [];
  try {
    await git('rev-parse', '--show-toplevel');
  } catch (error) {
    if (!(error instanceof Error && 'stderr' in error && String(error.stderr).includes('not a git repository'))) throw error;
    // A private empty index lets git apply the folder's own ignore rules without initializing it.
    const repo = join(folder, 'plain.git');
    if (!(await stat(repo))) await git('init', '--bare', '-q', repo);
    args = [`--git-dir=${repo}`, `--work-tree=${root}`, 'ls-files', '--exclude=node_modules/', '--exclude=.venv/', '--exclude=venv/', '--exclude=__pycache__/'];
  }
  const output = await git(...(args.length ? args : ['ls-files']), '--cached', '--others', '--exclude-standard', '-z', '--', '.');
  return [...new Set(new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(output).split('\0').filter(Boolean))].sort();
}

function changes(before: Entry[], now: Entry[]) {
  const saved = new Map(before.map(file => [file.path, file]));
  const current = new Map(now.map(file => [file.path, file]));
  const files = [];
  for (const path of [...new Set([...saved.keys(), ...current.keys()])].sort()) {
    const then = saved.get(path),
      live = current.get(path);
    if (then?.hash !== live?.hash || then?.mode !== live?.mode) files.push({ path, action: !then ? 'Remove' : !live ? 'Recreate' : 'Replace', from: live?.bytes, to: then?.bytes });
  }
  return files;
}

export interface CheckpointStore {
  list(): Promise<CheckpointInfo[]>;
  create(name: string): Promise<CheckpointInfo>;
  compare(key: string): Promise<CheckpointComparison>;
  restore(key: string, expected: string, selection: string[], idle: () => void): Promise<CheckpointInfo>;
}

export async function checkpoints(data: string, id: string, cwd: string): Promise<CheckpointStore> {
  if ((await lstat(cwd)).isSymbolicLink()) throw new Error('Cannot checkpoint a linked workspace.');
  const root = await realpath(cwd);
  if (root.split(sep).some(part => part.toLowerCase() === '.git')) throw new Error('Cannot checkpoint Git metadata.');
  const local = relative(root, await realpath(data));
  if (!isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`)) throw new Error('Cannot checkpoint a workspace that contains Arkride data.');
  const folder = join(data, 'checkpoints', hash(JSON.stringify([id, root])));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  async function scan(store: boolean) {
    const files: Entry[] = [];
    let total = 0;
    for (const path of await paths(root, folder)) {
      const info = await inspect(root, path);
      if (!info) continue;
      total += info.size;
      if (info.size > 64 * 1024 ** 2 || total > 512 * 1024 ** 2) throw new Error('Checkpoint limit: 64 MiB per file, 512 MiB per workspace.');
      const bytes = await readFile(join(root, path));
      const key = hash(bytes);
      if (store) {
        const blob = join(folder, key);
        if (!(await stat(blob))) await persist(blob, bytes);
      }
      files.push({ path, hash: key, mode: info.mode & 0o777, bytes: bytes.length });
    }
    return files;
  }
  async function persist(path: string, bytes: string | Buffer) {
    const temp = join(folder, randomUUID());
    await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  }
  async function save(name: string, files: Entry[]) {
    const entry = { id: randomUUID(), name, at: Date.now(), files };
    await persist(join(folder, entry.id + '.json'), JSON.stringify(entry));
    return summary(entry);
  }
  async function load(key: string): Promise<Checkpoint> {
    if (typeof key !== 'string' || !/^[-a-f0-9]{36}$/.test(key)) throw new Error('Invalid checkpoint.');
    const entry: Checkpoint = JSON.parse(await readFile(join(folder, key + '.json'), 'utf8'));
    if (entry.id !== key || !Array.isArray(entry.files)) throw new Error('Invalid checkpoint.');
    for (const file of entry.files) {
      parts(file.path);
      if (typeof file.hash !== 'string' || !digest.test(file.hash) || !Number.isInteger(file.mode) || file.mode < 0 || file.mode > 0o777) throw new Error('Corrupt checkpoint.');
    }
    return entry;
  }
  async function bytes(file: Entry) {
    const data = await readFile(join(folder, file.hash));
    if (hash(data) !== file.hash) throw new Error(`Damaged checkpoint file: ${file.path}`);
    return data;
  }
  const revision = (entry: Checkpoint, now: Entry[]) => hash(JSON.stringify([entry, now]));
  return {
    async list() {
      const result = [];
      for (const file of await readdir(folder)) if (file.endsWith('.json')) result.push(summary(await load(file.slice(0, -5))));
      return result.sort((a, b) => b.at - a.at);
    },
    async create(name: string) {
      if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('Enter a checkpoint name (up to 100 characters).');
      return save(name.trim(), await scan(true));
    },
    async compare(key: string) {
      const entry = await load(key),
        now = await scan(false);
      return { revision: revision(entry, now), files: changes(entry.files, now) };
    },
    async restore(key: string, expected: string, selection: string[], idle: () => void) {
      const entry = await load(key),
        now = await scan(true);
      if (expected !== revision(entry, now)) throw stale();
      const changed = new Set(changes(entry.files, now).map(file => file.path));
      if (!Array.isArray(selection) || !selection.length || selection.some(path => !changed.has(path))) throw new Error('Choose changed files from this comparison.');
      const saved = new Map(entry.files.map(file => [file.path, file]));
      const current = new Map(now.map(file => [file.path, file]));
      const selected = new Set(selection);
      async function check(path: string) {
        const live = current.get(path),
          info = await inspect(root, path);
        if (!live && info) throw new Error(`An ignored file blocks restore: ${path}`);
        if (live && (!info || (info.mode & 0o777) !== live.mode || hash(await readFile(join(root, path))) !== live.hash)) throw stale();
      }
      for (const path of selected) {
        await check(path);
        const file = saved.get(path);
        if (file) await bytes(file);
        const live = current.get(path);
        if (live) await bytes(live);
      }
      idle();
      const recovery = await save(`Before restoring ${entry.name}`, now);
      for (const path of selected) {
        const target = join(root, path),
          file = saved.get(path);
        if (!file) {
          await check(path);
          idle();
          await unlink(target);
          continue;
        }
        const content = await bytes(file);
        await check(path);
        await mkdir(dirname(target), { recursive: true });
        const temp = join(dirname(target), `.arkride-${randomUUID()}`);
        await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
        try {
          await chmod(temp, file.mode);
          await check(path);
          idle();
          await rename(temp, target);
        } finally {
          if (await stat(temp)) await unlink(temp);
        }
      }
      return recovery;
    },
  };
}
