import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs, { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { Project, WorkspaceFile, WorkspaceReview } from '../shared/types.ts';

export interface Workspace {
  /** Root of the worktree. */
  folder: string;
  /** Where omp runs: `folder`, or the project's subfolder in it. */
  cwd: string;
}

type ProjectRef = Pick<Project, 'id' | 'path'>;
/** What `apply` did. Unless applied, nothing was written. */
export type Applied =
  | { status: 'applied' }
  /** `unresolved`: the copy still holds conflict markers. `conflicts`: git cannot merge these with the project's. */
  | { status: 'unresolved' | 'conflicts'; files: string[] };
/** A session's copy, named by the session it belongs to. */
type Copy = { id: string; workspace: Workspace };
/** `revision`: the source's tree that was merged in. `changed`: what differs from the tree taken before. */
export type Taken = { revision: string; conflicts: string[]; changed: string[] };
type Review = Omit<WorkspaceReview, 'overlaps'>;
/** Where git runs, and the options that point it at a repository. */
type Side = { cwd: string; args: string[] };
type Env = Record<string, string>;
/** One side of a file git could not merge: 1 is the base, 2 ours, 3 theirs. */
type Stage = { mode: string; object: string; stage: string; path: string };

/** Our conflict labels are the commit ids given to merge-tree, so ordinary text with markers does not match. */
const MARKERS = '^(<{7}|>{7}) [0-9a-f]{40}';
const EXCLUDE = 'node_modules/\n.venv/\nvenv/\n__pycache__/\n';
/** A plain folder's first copy stores it all, then writes it out again: past this it takes minutes and fills the disk. */
const PLAIN_LIMIT = 2 * 1024 ** 3;
/**
 * Outranks the project's .gitattributes, so a plain folder keeps its exact bytes, and no blob needs converting, which
 * would stop git streaming it into the first pack. `-working-tree-encoding` is an error to git, hence `!`.
 */
const ATTRIBUTES = '* -text -filter -ident !working-tree-encoding\n';
/** Variables that would point git somewhere else than asked. */
const LOCATION = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX'];

function run(side: Side, args: string[], env?: Env) {
  const { promise, resolve, reject } = Promise.withResolvers<{ code: number | null; out: string; err: string }>();
  const inherited = { ...process.env };
  for (const name of LOCATION) delete inherited[name];
  const child = spawn('git', ['-c', 'core.longpaths=true', '-c', 'core.quotePath=false', ...side.args, ...args], {
    cwd: side.cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...inherited,
      // Errors are matched by their English text.
      LC_ALL: 'C',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_AUTHOR_NAME: 'Arkride',
      GIT_AUTHOR_EMAIL: 'arkride@localhost',
      GIT_COMMITTER_NAME: 'Arkride',
      GIT_COMMITTER_EMAIL: 'arkride@localhost',
      ...env,
    },
  });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.on('data', chunk => err.push(chunk));
  child.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') reject(error);
    else if (existsSync(side.cwd)) reject(new Error('Git is not installed. Install Git to use isolated sessions.'));
    else reject(new Error(`The folder ${side.cwd} does not exist.`));
  });
  child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString().trim() }));
  return promise;
}

async function git(side: Side, args: string[], env?: Env) {
  const { code, out, err } = await run(side, args, env);
  if (code !== 0) throw new Error(`Git could not run ${args.find(arg => !arg.startsWith('-'))}: ${err}`);
  return out;
}

/** For commands that print one value. */
const line = async (side: Side, args: string[], env?: Env) => (await git(side, args, env)).replace(/\n$/, '');
const fields = (out: string) => out.split('\0').filter(Boolean);
const at = (cwd: string): Side => ({ cwd, args: [] });
const baseRef = (sessionId: string) => `refs/arkride/${sessionId}`;

function inside(folder: string, path: string) {
  const rest = relative(folder, path);
  return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** The root of the user's work tree, found from how deep in the copy the project is. */
function projectRoot(project: ProjectRef, workspace: Workspace) {
  const depth = relative(workspace.folder, workspace.cwd).split(sep).filter(Boolean).length;
  return resolve(project.path, ...Array<string>(depth).fill('..'));
}

const shadowSide = (gitDir: string, path: string): Side => ({ cwd: path, args: [`--git-dir=${gitDir}`, `--work-tree=${path}`] });

/** The project's side of the repository that owns the copy, even if the user ran `git init` since. */
async function projectSide(project: ProjectRef, workspace: Workspace) {
  const common = await line(at(workspace.folder), ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return basename(common) === `${project.id}.git` ? shadowSide(common, project.path) : at(projectRoot(project, workspace));
}

async function requireGit(cwd: string) {
  const version = await line(at(cwd), ['--version']);
  const [, major, minor] = /(\d+)\.(\d+)/.exec(version) ?? [];
  if (!(Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 38))) throw new Error(`Isolated sessions need Git 2.38 or newer. This computer has ${version}.`);
}

function nestedRefusal(paths: string[]) {
  return new Error(`This folder contains other git repositories: ${paths.join(', ')}. Add those as projects and work in them instead.`);
}

/** Stops before git reads a plain folder too large to copy. What git ignores does not count. */
async function refuseTooLarge(side: Side, limit: number) {
  let size = 0;
  for (const path of fields(await git(side, ['ls-files', '-z', '--others', '--exclude-standard']))) {
    // A file may go while the list is read.
    size += (await lstat(join(side.cwd, path)).catch(() => null))?.size ?? 0;
    if (size > limit)
      throw new Error(
        `This folder holds more than ${limit / 1024 ** 3} GB, too much for an isolated copy. Turn off Isolated copy to work in the folder itself, or list its large files in a .gitignore there.`,
      );
  }
}

async function commit(side: Side, tree: string, parent: string) {
  return line(side, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Arkride']);
}

/** The project's HEAD, or '' when there is none. */
const head = async (side: Side) => (await run(side, ['rev-parse', '-q', '--verify', 'HEAD'])).out.trim();

/** Merges two trees that both started from `base`. The resulting tree holds conflict markers where they disagree. */
async function merge(side: Side, base: string, ours: string, theirs: string) {
  const [first, second] = await Promise.all([commit(side, ours, base), commit(side, theirs, base)]);
  const { code, out, err } = await run(side, ['merge-tree', '--write-tree', '-z', '--no-messages', first, second]);
  if (code !== 0 && code !== 1) throw new Error(`Git could not merge: ${err}`);
  const [tree, ...rest] = fields(out);
  // `<mode> <object> <stage>\t<path>`, one per side of each conflicting file.
  const stages: Stage[] = rest.map(entry => {
    const tab = entry.indexOf('\t');
    const [mode, object, stage] = entry.slice(0, tab).split(' ');
    return { mode, object, stage, path: entry.slice(tab + 1) };
  });
  return { tree, stages, conflicts: [...new Set(stages.map(entry => entry.path))] };
}

const unresolved = async (side: Side, base: string, tree: string) =>
  // `--text`: a file marked `-diff` would otherwise be skipped.
  fields(await git(side, ['diff-tree', '-r', '--name-only', '-z', '--no-renames', '--no-textconv', '--text', `-G${MARKERS}`, base, tree]));

const changedBetween = async (side: Side, from: string, to: string) => fields(await git(side, ['diff-tree', '-r', '--name-only', '-z', '--no-renames', from, to]));

/** Git keeps a repository inside the copy as a bare reference, so none of its files would arrive anywhere. */
async function refuseNewRepositories(side: Side, base: string, tree: string) {
  // `:<mode> <mode> <object> <object> <status>` and the path, in turn.
  const parts = fields(await git(side, ['diff-tree', '-r', '--raw', '-z', '--no-renames', base, tree]));
  const added: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [from, to] = parts[i].slice(1).split(' ');
    if (to === '160000' && from !== '160000') added.push(parts[i + 1]);
  }
  if (added.length) {
    throw new Error(
      `Nothing was changed: these folders in the session's copy are git repositories of their own, so their files would be lost: ${added.join(', ')}. Remove the .git folder in each so that its files are included, or move it out of the copy.`,
    );
  }
}

/**
 * Files the change from `now` to `tree` adds where something already is. What `now` lacks but the disk has is ignored by
 * git, and git would overwrite it without asking.
 */
async function inTheWay(side: Side, root: string, now: string, tree: string) {
  const parts = fields(await git(side, ['diff-tree', '-r', '--name-status', '-z', '--no-renames', now, tree]));
  const added: string[] = [];
  const deleted: string[] = [];
  for (let i = 0; i < parts.length; i += 2) (parts[i] === 'A' ? added : parts[i] === 'D' ? deleted : []).push(parts[i + 1]);
  // Windows and macOS see a rename that only changes case as the same file.
  const gone = deleted.map(path => path.toLowerCase());
  const blocked: string[] = [];
  for (const path of added) {
    const names = path.split('/');
    for (let depth = 1; depth <= names.length; depth++) {
      const part = names.slice(0, depth).join('/');
      const found = await lstat(join(root, part)).catch(() => undefined);
      if (!found) break;
      const lower = part.toLowerCase();
      if (found.isDirectory() ? depth < names.length || gone.some(old => old.startsWith(`${lower}/`)) : gone.includes(lower)) continue;
      blocked.push(part);
      break;
    }
  }
  return blocked;
}

/** Electron's own `fs` takes an `.asar` file for a folder, which it then cannot delete; copies have one once Electron is installed in them. */
const { rm: rmTree } = ((process.getBuiltinModule('original-fs') as typeof fs | undefined) ?? fs).promises;

const BUSY = ['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM'];

/** Deletes a folder, trying for about a second while something uses it. `rm`'s own retries multiply with every level of folders, up to hours. */
async function removeTree(folder: string) {
  for (let tries = 10; ; tries--) {
    try {
      return await rmTree(folder, { recursive: true, force: true });
    } catch (error) {
      if (!tries || !BUSY.includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await setTimeout(100);
    }
  }
}

/** Isolated copies of projects, as git worktrees under one folder. */
export class Workspaces {
  #folder: string;
  #queues = new Map<string, Promise<unknown>>();
  #plainLimit: number;

  constructor(folder: string, plainLimit = PLAIN_LIMIT) {
    this.#folder = resolve(folder);
    this.#plainLimit = plainLimit;
  }

  /** One change at a time per project; a failure does not stop the next. */
  #serial<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#queues.get(projectId) ?? Promise.resolve()).then(work, work);
    this.#queues.set(projectId, next);
    return next;
  }

  /** Where the copy of `sessionId` is, whether or not it exists. */
  folderOf(sessionId: string) {
    return join(this.#folder, createHash('sha256').update(sessionId).digest('hex').slice(0, 12));
  }

  /** Hands over the tree of what is on disk now, staged through a throwaway index so the real one is left alone. */
  async #snapshot<T>(side: Side, work: (tree: string, env: Env) => T | Promise<T>): Promise<T> {
    const index = join(this.#folder, `${randomUUID()}.index`);
    try {
      const real = await line(side, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
      try {
        const { atime, mtime } = await stat(real);
        await copyFile(real, index);
        // Git rereads files no older than the index; a newer copy would hide a quick edit.
        await utimes(index, atime, mtime);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const env = { GIT_INDEX_FILE: index };
      await git(side, ['add', '-A'], env);
      return await work(await line(side, ['write-tree'], env), env);
    } finally {
      await rm(index, { force: true });
    }
  }

  #tree(folder: string) {
    return this.#snapshot(at(folder), tree => tree);
  }

  async #shadow(project: ProjectRef) {
    const gitDir = join(this.#folder, `${project.id}.git`);
    if (!existsSync(join(gitDir, 'info', 'exclude'))) {
      await git(at(this.#folder), ['init', '-q', '--bare', gitDir]);
      await git(at(gitDir), ['config', 'core.autocrlf', 'false']);
      await mkdir(join(gitDir, 'info'), { recursive: true });
      await writeFile(join(gitDir, 'info', 'attributes'), ATTRIBUTES);
      // Last: its presence says the repository is set up.
      await writeFile(join(gitDir, 'info', 'exclude'), EXCLUDE);
    }
    return shadowSide(gitDir, project.path);
  }

  /** The shadow repository's own index keeps what it has read, so later snapshots are quick. */
  async #shadowTree(side: Side, gitDir: string) {
    // Left by a git that was killed; only `create` writes this index, one at a time.
    await rm(join(gitDir, 'index.lock'), { force: true });
    // The first time, one pack instead of a file per blob, which is many times faster on Windows. Never in the config:
    // diffs would treat every file as binary. A failed `add` writes no index, so the next try streams again.
    const first = !existsSync(join(gitDir, 'index'));
    if (first) await refuseTooLarge(side, this.#plainLimit);
    const packed = first ? ['-c', 'core.bigFileThreshold=1'] : [];
    const added = await run(side, [...packed, 'add', '-A']);
    if (added.code !== 0) {
      const empty = [...added.err.matchAll(/'(.+?)\/?' does not have a commit checked out/g)].map(match => match[1]);
      throw empty.length ? nestedRefusal(empty) : new Error(`Git could not read the project: ${added.err}`);
    }
    const tree = await line(side, ['write-tree']);
    const nested = fields(await git(side, ['ls-tree', '-r', '-z', tree]))
      .filter(entry => entry.startsWith('160000 '))
      .map(entry => entry.slice(entry.indexOf('\t') + 1));
    if (nested.length) {
      await rm(join(gitDir, 'index'), { force: true });
      throw nestedRefusal(nested);
    }
    return tree;
  }

  /** `from`: copy that session's workspace, base included, instead of the project (a fork). */
  create(project: ProjectRef, sessionId: string, from?: { sessionId: string; workspace: Workspace }): Promise<Workspace> {
    return this.#serial(project.id, async () => {
      await mkdir(this.#folder, { recursive: true });
      await requireGit(this.#folder);
      const folder = this.folderOf(sessionId);
      // A copy is made for a session without one, so a folder already there is what a failed cleanup left of the last.
      if (existsSync(folder)) {
        await this.#drop(project, sessionId, { folder, cwd: folder }).catch((error: Error) => {
          throw new Error(`The copy left over at ${folder} could not be removed. Close what is using it, then try again. ${error.message}`, { cause: error });
        });
      }

      let side: Side;
      let prefix: string;
      let base: string;
      let files: string | undefined;
      if (from) {
        side = await projectSide(project, from.workspace);
        prefix = relative(from.workspace.folder, from.workspace.cwd);
        base = await line(at(from.workspace.folder), ['rev-parse', '--verify', baseRef(from.sessionId)]);
        files = await this.#tree(from.workspace.folder);
      } else {
        const found = await run(at(project.path), ['rev-parse', '--show-prefix']);
        // Anything else, such as a repository git does not trust, must not be mistaken for a plain folder.
        if (found.code !== 0 && !found.err.includes('not a git repository')) throw new Error(`Git could not open the project: ${found.err}`);
        const sub = found.out.replace(/\/?\n$/, '');
        // A folder the surrounding repository ignores would be copied empty from it.
        if (found.code === 0 && !(sub && (await run(at(project.path), ['check-ignore', '-q', '--', '.'])).code === 0)) {
          prefix = sub;
          side = at(resolve(project.path, ...prefix.split('/').filter(Boolean).fill('..')));
          const parent = await head(side);
          base = await commit(side, await this.#snapshot(side, tree => tree), parent);
        } else {
          prefix = '';
          side = await this.#shadow(project);
          base = await commit(side, await this.#shadowTree(side, join(this.#folder, `${project.id}.git`)), '');
        }
      }

      const workspace = { folder, cwd: join(folder, prefix) };
      try {
        await git(side, ['update-ref', baseRef(sessionId), base]);
        // No checkout here, so the user's post-checkout hook does not run. Forced past the entry of an earlier copy
        // here whose folder is gone.
        await git(side, ['worktree', 'add', '-q', '-f', '--detach', '--no-checkout', folder, base]);
        await git(at(folder), ['read-tree', '-m', '-u', files ?? 'HEAD']);
        await mkdir(workspace.cwd, { recursive: true });
      } catch (error) {
        await this.#drop(project, sessionId, workspace);
        throw error;
      }
      return workspace;
    });
  }

  async review(project: ProjectRef, sessionId: string, workspace: Workspace): Promise<Review> {
    const copy = at(workspace.folder);
    const [side, base] = await Promise.all([projectSide(project, workspace), line(copy, ['rev-parse', '--verify', baseRef(sessionId)])]);
    const [revision, now, baseTree] = await Promise.all([this.#tree(workspace.folder), this.#snapshot(side, tree => tree), line(copy, ['rev-parse', `${base}^{tree}`])]);
    const behind = now !== baseTree;
    const [listed, marked, merged] = await Promise.all([
      git(copy, ['diff-tree', '-r', '--raw', '--numstat', '-z', '--no-renames', base, revision]),
      unresolved(copy, base, revision),
      behind ? merge(copy, base, now, revision) : undefined,
    ]);
    const files = new Map<string, WorkspaceFile>();
    const parts = fields(listed);
    for (let i = 0; i < parts.length; i++) {
      // All `:modes objects status`, path pairs come first, then `added\tremoved\tpath`.
      if (parts[i].startsWith(':')) {
        const status = parts[i].at(-1) === 'A' ? 'added' : parts[i].at(-1) === 'D' ? 'deleted' : 'modified';
        const path = parts[++i];
        files.set(path, { path, status, added: null, removed: null });
      } else {
        const [added, removed, ...path] = parts[i].split('\t');
        const file = files.get(path.join('\t'))!;
        if (added !== '-') {
          file.added = Number(added);
          file.removed = Number(removed);
        }
      }
    }
    return { revision, files: [...files.values()], behind, conflicts: merged?.conflicts ?? [], unresolved: marked };
  }

  /** Unified diff of one file, base against copy. */
  async diff(_project: ProjectRef, sessionId: string, workspace: Workspace, path: string) {
    const tree = await this.#tree(workspace.folder);
    return git(at(workspace.folder), ['--literal-pathspecs', 'diff-tree', '-p', '--no-renames', '--no-ext-diff', '--no-textconv', baseRef(sessionId), tree, '--', path]);
  }

  /** Cheap list of changed paths, for overlaps. */
  async changedPaths(sessionId: string, workspace: Workspace) {
    const tree = await this.#tree(workspace.folder);
    return changedBetween(at(workspace.folder), baseRef(sessionId), tree);
  }

  /** Whether the copy has something to finalize. In the project's queue, so no copy is read half written or removed. */
  hasChanges(project: ProjectRef, sessionId: string, workspace: Workspace) {
    return this.#serial(project.id, async () => (await this.changedPaths(sessionId, workspace)).length > 0);
  }

  /** Reconnects the copies of a git project whose folder moved; a plain folder's need nothing. */
  relink(project: ProjectRef, workspaces: Workspace[]): Promise<void> {
    return this.#serial(project.id, async () => {
      // Fails harmlessly where the project's repository does not own the copy.
      for (const workspace of workspaces) await run(at(projectRoot(project, workspace)), ['worktree', 'repair', workspace.folder]);
    });
  }

  /** Changes the copy from tree `current` to `tree` and makes `commit(baseTree)` its new starting point. */
  async #rebase(side: Side, sessionId: string, folder: string, current: string, tree: string, baseTree: string) {
    const copy = at(folder);
    const base = await commit(side, baseTree, await head(side));
    await git(copy, ['add', '-A']);
    await git(copy, ['read-tree', '-m', '-u', current, tree]);
    await git(copy, ['update-ref', '--no-deref', 'HEAD', base]);
    await git(copy, ['update-ref', baseRef(sessionId), base]);
  }

  /** Merges the copy's changes into the project. With `revision`, only the state that was reviewed. */
  apply(project: ProjectRef, sessionId: string, workspace: Workspace, revision?: string): Promise<Applied> {
    return this.#serial(project.id, async () => {
      const copy = at(workspace.folder);
      const side = await projectSide(project, workspace);
      const base = await line(copy, ['rev-parse', '--verify', baseRef(sessionId)]);
      const changed = await this.#tree(workspace.folder);
      if (revision !== undefined && changed !== revision) throw new Error("The session's copy changed since you reviewed it. Review it again.");
      await refuseNewRepositories(copy, base, changed);
      const marked = await unresolved(copy, base, changed);
      if (marked.length) return { status: 'unresolved', files: marked };
      const { tree, conflicts } = await this.#snapshot(side, async (now, env) => {
        const merged = await merge(copy, base, now, changed);
        const { tree, conflicts } = merged;
        if (conflicts.length) return merged;
        const blocked = await inTheWay(side, projectRoot(project, workspace), now, tree);
        if (blocked.length) throw new Error(`Nothing was changed: the project has files git ignores where this session adds its own: ${blocked.join(', ')}.`);
        // Checks every file before it writes any.
        const written = await run(side, ['read-tree', '-m', '-u', now, tree], env);
        if (written.code !== 0) {
          // Only these come from git's check, which runs before any file is written.
          if (/not uptodate|would be (overwritten|removed)/.test(written.err)) throw new Error(`Nothing was changed: a file in the project was edited just now. ${written.err}`);
          throw new Error(
            `The project could not be written completely: some files may have been written and others not. The session's copy is kept. Close what is using these files, then finalize again. ${written.err}`,
          );
        }
        return merged;
      });
      if (conflicts.length) return { status: 'conflicts', files: conflicts };
      try {
        await this.#rebase(side, sessionId, workspace.folder, changed, tree, tree);
      } catch (error) {
        throw new Error(`The changes WERE applied to the project, but the session's copy could not be brought up to date. ${(error as Error).message}`, { cause: error });
      }
      return { status: 'applied' };
    });
  }

  /** Merges the project's present state into the copy; resolves with the paths left in conflict there. */
  update(project: ProjectRef, sessionId: string, workspace: Workspace): Promise<string[]> {
    return this.#serial(project.id, async () => {
      const copy = at(workspace.folder);
      const side = await projectSide(project, workspace);
      const base = await line(copy, ['rev-parse', '--verify', baseRef(sessionId)]);
      const changed = await this.#tree(workspace.folder);
      const marked = await unresolved(copy, base, changed);
      if (marked.length) throw new Error(`Resolve the conflict markers in ${marked.join(', ')} before updating again.`);
      const now = await this.#snapshot(side, tree => tree);
      if (now === (await line(copy, ['rev-parse', `${base}^{tree}`]))) return [];
      const { tree, stages, conflicts } = await merge(copy, base, now, changed);
      await this.#rebase(side, sessionId, workspace.folder, changed, await this.#keepSession(copy, tree, stages), now);
      return conflicts;
    });
  }

  /**
   * Merges what the source session changed into the target's copy, and nowhere else. A conflicting file holds markers;
   * one git cannot merge line by line holds one side whole, the target's for a binary one. `previous`: the source's tree
   * that was taken before.
   */
  take(project: ProjectRef, source: Copy, target: Copy, previous?: string): Promise<Taken> {
    return this.#serial(project.id, async () => {
      const theirs = at(source.workspace.folder);
      const ours = at(target.workspace.folder);
      const [from, to] = await Promise.all([theirs, ours].map(side => line(side, ['rev-parse', '--path-format=absolute', '--git-common-dir'])));
      // `git init` between the two copies: neither side has the other's history.
      if (from !== to) throw new Error('Nothing was changed: the two copies belong to different repositories.');
      const [base, own, revision, current] = await Promise.all([
        line(theirs, ['rev-parse', '--verify', baseRef(source.id)]),
        line(ours, ['rev-parse', '--verify', baseRef(target.id)]),
        this.#tree(source.workspace.folder),
        this.#tree(target.workspace.folder),
      ]);
      await refuseNewRepositories(theirs, base, revision);
      const unfinished = await unresolved(theirs, base, revision);
      if (unfinished.length) throw new Error(`Nothing was changed: that session still has conflict markers in ${unfinished.join(', ')}.`);
      const marked = await unresolved(ours, own, current);
      if (marked.length) throw new Error(`Nothing was changed: resolve the conflict markers in ${marked.join(', ')} first.`);
      const { tree, conflicts } = await merge(ours, base, current, revision);
      const blocked = await inTheWay(ours, target.workspace.folder, current, tree);
      if (blocked.length) throw new Error(`Nothing was changed: this copy has files git ignores where that session adds its own: ${blocked.join(', ')}.`);
      await git(ours, ['add', '-A']);
      // The index stays at `tree`: a file only it knows of, now ignored, would leave the copy's next snapshot.
      await git(ours, ['read-tree', '-m', '-u', current, tree]);
      return { revision, conflicts, changed: previous ? await changedBetween(theirs, previous, revision) : [] };
    });
  }

  /** Whether the copy still holds exactly the tree `revision`. */
  async holds(workspace: Workspace, revision: string) {
    return (await this.#tree(workspace.folder)) === revision;
  }

  /** A file git cannot put markers in (binary) keeps the project's version; the copy keeps the session's, so its work is not lost. */
  async #keepSession(side: Side, tree: string, stages: Stage[]) {
    const keep: string[] = [];
    for (const theirs of stages) {
      if (theirs.stage !== '3' || !stages.some(ours => ours.stage === '2' && ours.path === theirs.path)) continue;
      const merged = await git(side, ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', theirs.path]);
      const object = merged.split(/[ \t]/)[2];
      if (stages.some(ours => ours.stage === '2' && ours.path === theirs.path && ours.object === object)) keep.push('--cacheinfo', `${theirs.mode},${theirs.object},${theirs.path}`);
    }
    if (!keep.length) return tree;
    const index = join(this.#folder, `${randomUUID()}.index`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await git(side, ['read-tree', tree], env);
      await git(side, ['update-index', '--add', ...keep], env);
      return await line(side, ['write-tree'], env);
    } finally {
      await rm(index, { force: true });
    }
  }

  async #drop(project: ProjectRef, sessionId: string, workspace: Workspace) {
    if (!inside(this.#folder, workspace.folder)) throw new Error(`${workspace.folder} is not a session copy made by Arkride.`);
    // Removes junctions themselves, not what they point to; git's own removal would follow them.
    await removeTree(workspace.folder);
    // The copy may be gone already, so ask both repositories that could own it.
    const sides: Side[] = [];
    const gitDir = join(this.#folder, `${project.id}.git`);
    if (existsSync(gitDir)) sides.push(at(gitDir));
    const root = projectRoot(project, workspace);
    if (existsSync(root) && (await run(at(root), ['rev-parse', '--git-dir'])).code === 0) sides.push(at(root));
    for (const side of sides) {
      // Fails where this repository does not own the copy. Unlike `prune`, leaves the user's other worktrees alone.
      await run(side, ['worktree', 'remove', '--force', workspace.folder]);
      await git(side, ['update-ref', '-d', baseRef(sessionId)]);
    }
  }

  /** Deletes the copy and its ref; fine when they are gone already. Without `workspace`, what `folderOf` holds. */
  remove(project: ProjectRef, sessionId: string, workspace?: Workspace): Promise<void> {
    const folder = this.folderOf(sessionId);
    return this.#serial(project.id, () => this.#drop(project, sessionId, workspace ?? { folder, cwd: folder }));
  }

  /** Deletes what Arkride kept for a project that was removed. */
  forget(project: ProjectRef): Promise<void> {
    return this.#serial(project.id, async () => {
      const gitDir = join(this.#folder, `${project.id}.git`);
      if (dirname(gitDir) !== this.#folder) throw new Error(`${project.id} is not a project id.`);
      await removeTree(gitDir);
    });
  }
}
