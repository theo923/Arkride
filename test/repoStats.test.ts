import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { repoStats } from '../src/main/repoStats.ts';

async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'arkride-stats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, ...args: string[]) {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false'];
  execFileSync('git', [...identity, ...args], { cwd, stdio: 'ignore', windowsHide: true });
}

async function repository(t: TestContext) {
  const repo = join(await scratch(t), 'my project');
  await mkdir(repo);
  git(repo, 'init', '-b', 'main');
  return repo;
}

test('counts nothing outside a repository and zero in an empty one', async t => {
  const plain = await scratch(t);
  assert.equal(await repoStats(plain), null);
  assert.equal(await repoStats(join(plain, 'missing')), null);
  const repo = await repository(t);
  assert.deepEqual(await repoStats(repo), { name: 'my project', fileCount: 0 });
  assert.equal(await repoStats(join(repo, '.git')), null);
});

test('counts tracked and unignored files of the whole repository from a nested directory', async t => {
  const repo = await repository(t);
  const nested = join(repo, 'packages', 'a b');
  await mkdir(nested, { recursive: true });
  await mkdir(join(repo, 'node_modules', 'dep'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'dep', 'index.js'), '');
  await writeFile(join(repo, '.gitignore'), 'node_modules/\n');
  await writeFile(join(nested, 'kept file.txt'), '');
  await writeFile(join(repo, 'gone.txt'), '');
  await writeFile(join(repo, 'removed.txt'), '');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'files');
  await writeFile(join(nested, 'new file.txt'), '');
  await unlink(join(repo, 'gone.txt')); // Unstaged deletion.
  git(repo, 'rm', 'removed.txt'); // Staged deletion.

  // .gitignore, kept file.txt, new file.txt.
  assert.deepEqual(await repoStats(nested), { name: 'my project', fileCount: 3 });
});

test('counts a conflicted file once, and a linked worktree under its own name', async t => {
  const repo = await repository(t);
  const file = join(repo, 'file.txt');
  const commit = async (text: string) => {
    await writeFile(file, text);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', text);
  };
  await commit('base');
  git(repo, 'switch', '-c', 'other');
  await commit('theirs');
  git(repo, 'switch', 'main');
  await commit('ours');
  assert.throws(() => git(repo, 'merge', 'other'));
  assert.deepEqual(await repoStats(repo), { name: 'my project', fileCount: 1 });
  await unlink(file);
  assert.deepEqual(await repoStats(repo), { name: 'my project', fileCount: 0 });

  const tree = join(repo, '..', 'side tree');
  git(repo, 'worktree', 'add', tree, 'other');
  await writeFile(join(tree, 'extra.txt'), '');
  assert.deepEqual(await repoStats(tree), { name: 'side tree', fileCount: 2 });
});
