import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, test } from 'node:test';
import { Workspaces, type Workspace } from '../src/main/workspace.ts';

const temp = mkdtempSync(join(tmpdir(), 'arkride-workspace-'));
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 10 }));
// The machine's git settings must not decide the results.
writeFileSync(join(temp, 'gitconfig'), '');
process.env.GIT_CONFIG_GLOBAL = join(temp, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const write = (folder: string, path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
};
const read = (folder: string, path: string) => readFileSync(join(folder, path), 'utf8');
/** Every file below a folder with its bytes, `.git` aside. */
const contents = (folder: string) =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && !/[\\/]\.git([\\/]|$)/.test(entry.parentPath))
      .map(entry => [join(entry.parentPath, entry.name).slice(folder.length), readFileSync(join(entry.parentPath, entry.name), 'base64')]),
  );

const lines = (changes: Record<number, string> = {}) => Array.from({ length: 9 }, (_, i) => changes[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

let count = 0;
function setup(isGit: boolean, { commit = isGit, sub = '' } = {}) {
  const root = join(temp, `case-${++count}`);
  const repo = join(root, 'project');
  const path = join(repo, sub);
  mkdirSync(path, { recursive: true });
  write(path, 'a.txt', lines());
  if (isGit) git(repo, 'init', '-q');
  if (commit) {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'first');
  }
  const project = { id: `project-${count}`, path };
  const data = join(root, 'data');
  const workspaces = new Workspaces(data);
  return {
    repo,
    path,
    data,
    project,
    workspaces,
    create: (id: string, from?: { sessionId: string; workspace: Workspace }) => workspaces.create(project, id, from),
    review: (id: string, workspace: Workspace) => workspaces.review(project, id, workspace),
    apply: async (id: string, workspace: Workspace) => workspaces.apply(project, id, workspace, (await workspaces.review(project, id, workspace)).revision),
  };
}

for (const isGit of [true, false]) {
  describe(isGit ? 'git project' : 'plain folder', () => {
    test('a copy has changes to finalize only until they are applied', async () => {
      const { workspaces, project, create, apply } = setup(isGit);
      const one = await create('one');
      assert.equal(await workspaces.hasChanges(project, 'one', one), false);
      write(one.cwd, 'a.txt', lines({ 2: 'one' }));
      assert.equal(await workspaces.hasChanges(project, 'one', one), true);
      await apply('one', one);
      assert.equal(await workspaces.hasChanges(project, 'one', one), false);
    });

    test('a copy still works after the project folder moved', async () => {
      const { path, workspaces, project, create } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'one' }));
      const moved = { ...project, path: `${path}-moved` };
      renameSync(path, moved.path);
      await workspaces.relink(moved, [one]);
      const { revision, files } = await workspaces.review(moved, 'one', one);
      assert.deepEqual(
        files.map(file => file.path),
        ['a.txt'],
      );
      assert.deepEqual(await workspaces.apply(moved, 'one', one, revision), { status: 'applied' });
      assert.equal(read(moved.path, 'a.txt'), lines({ 2: 'one' }));
    });

    test('two copies change different lines of the same file and both apply', async () => {
      const { path, create, review, apply } = setup(isGit);
      const one = await create('one');
      const two = await create('two');
      write(one.cwd, 'a.txt', lines({ 2: 'one' }));
      write(two.cwd, 'a.txt', lines({ 8: 'two' }));
      await apply('one', one);
      assert.equal(read(path, 'a.txt'), lines({ 2: 'one' }));
      const second = await review('two', two);
      assert.equal(second.behind, true);
      assert.deepEqual(second.conflicts, []);
      await apply('two', two);
      assert.equal(read(path, 'a.txt'), lines({ 2: 'one', 8: 'two' }));
      // The applied copy starts over from the project.
      assert.deepEqual(await review('two', two).then(r => [r.files, r.behind]), [[], false]);
      assert.equal(existsSync(join(path, '.git')), isGit);
    });

    test('the same line conflicts, and update puts markers in the copy only', async () => {
      const { path, workspaces, project, create, review, apply } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'session' }));
      write(path, 'a.txt', lines({ 2: 'user' }));
      const before = contents(path);
      assert.deepEqual((await review('one', one)).conflicts, ['a.txt']);
      assert.deepEqual(await apply('one', one), { status: 'conflicts', files: ['a.txt'] });
      assert.deepEqual(contents(path), before);

      assert.deepEqual(await workspaces.update(project, 'one', one), ['a.txt']);
      assert.deepEqual(contents(path), before);
      assert.match(read(one.cwd, 'a.txt'), /^<{7} [0-9a-f]{40}\nuser\n=======\nsession\n>{7} [0-9a-f]{40}$/m);
      assert.deepEqual((await review('one', one)).unresolved, ['a.txt']);
      assert.deepEqual(await apply('one', one), { status: 'unresolved', files: ['a.txt'] });
      assert.deepEqual(contents(path), before);
      await assert.rejects(workspaces.update(project, 'one', one), /Resolve the conflict markers/);

      // Markers that are not ours are ordinary text.
      write(one.cwd, 'a.txt', lines({ 2: '<<<<<<< HEAD' }));
      assert.deepEqual((await review('one', one)).unresolved, []);
      await apply('one', one);
      assert.equal(read(path, 'a.txt'), lines({ 2: '<<<<<<< HEAD' }));
    });

    test('adds, deletes, binary, CRLF and unusual paths come through', async () => {
      const { path, workspaces, project, create, review, apply } = setup(isGit);
      write(path, 'gone.txt', 'bye\n');
      write(path, 'crlf.txt', 'one\r\ntwo\r\n');
      write(path, 'dir with space/ünï cødé.txt', 'old\n');
      const one = await create('one');
      assert.equal(read(one.cwd, 'crlf.txt'), 'one\r\ntwo\r\n');
      rmSync(join(one.cwd, 'gone.txt'));
      write(one.cwd, 'crlf.txt', 'one\r\n2\r\n');
      write(one.cwd, 'dir with space/ünï cødé.txt', 'new\n');
      write(one.cwd, 'blob.bin', Buffer.from([0, 1, 2, 0, 255]));
      const { files } = await review('one', one);
      assert.deepEqual(
        files.sort((a, b) => (a.path < b.path ? -1 : 1)),
        [
          { path: 'blob.bin', status: 'added', added: null, removed: null },
          { path: 'crlf.txt', status: 'modified', added: 1, removed: 1 },
          { path: 'dir with space/ünï cødé.txt', status: 'modified', added: 1, removed: 1 },
          { path: 'gone.txt', status: 'deleted', added: 0, removed: 1 },
        ],
      );
      assert.match(await workspaces.diff(project, 'one', one, 'dir with space/ünï cødé.txt'), /-old\n\+new/);
      assert.equal(await workspaces.diff(project, 'one', one, '*'), '');
      assert.deepEqual(
        (await workspaces.changedPaths('one', one)).sort(),
        files.map(file => file.path),
      );
      await apply('one', one);
      assert.equal(existsSync(join(path, 'gone.txt')), false);
      assert.equal(read(path, 'crlf.txt'), 'one\r\n2\r\n');
      assert.equal(read(path, 'dir with space/ünï cødé.txt'), 'new\n');
      assert.deepEqual(readFileSync(join(path, 'blob.bin')), Buffer.from([0, 1, 2, 0, 255]));
    });

    test('a stale review is rejected', async () => {
      const { path, workspaces, project, create, review } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'seen' }));
      const { revision } = await review('one', one);
      write(one.cwd, 'a.txt', lines({ 2: 'unseen' }));
      await assert.rejects(workspaces.apply(project, 'one', one, revision), /changed since you reviewed it/);
      assert.equal(read(path, 'a.txt'), lines());
    });

    test('a file git ignores in the project is not overwritten, and nothing else is written', async () => {
      const { path, create, apply } = setup(isGit);
      write(path, '.gitignore', 'secret\n');
      write(path, 'secret', 'mine\n');
      const one = await create('one');
      write(one.cwd, '.gitignore', '');
      write(one.cwd, 'secret', 'theirs\n');
      write(one.cwd, 'a.txt', lines({ 2: 'session' }));
      const before = contents(path);
      await assert.rejects(apply('one', one), /Nothing was changed/);
      assert.deepEqual(contents(path), before);
    });

    test('a case-only rename and a file that becomes a folder still apply', async () => {
      const { path, create, apply } = setup(isGit);
      write(path, 'Name.txt', 'name\n');
      write(path, 'thing', 'file\n');
      const one = await create('one');
      // Git on Windows only takes a change of case when told so.
      git(one.folder, 'mv', 'Name.txt', 'name.txt');
      rmSync(join(one.cwd, 'thing'));
      write(one.cwd, 'thing/inner.txt', 'inner\n');
      await apply('one', one);
      assert.equal(read(path, 'thing/inner.txt'), 'inner\n');
      assert.ok(readdirSync(path).includes('name.txt'));
    });

    test('apply says so when only the copy could not be updated, and can be repeated', async () => {
      const { path, create, apply } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'session' }));
      const lock = join(git(one.folder, 'rev-parse', '--absolute-git-dir').trim(), 'index.lock');
      writeFileSync(lock, '');
      await assert.rejects(apply('one', one), /changes WERE applied/);
      assert.equal(read(path, 'a.txt'), lines({ 2: 'session' }));
      rmSync(lock);
      await apply('one', one);
      assert.equal(read(path, 'a.txt'), lines({ 2: 'session' }));
    });

    test('a binary conflict keeps the version of the session in the copy', async () => {
      const { path, workspaces, project, create } = setup(isGit);
      write(path, 'blob.bin', Buffer.from([0, 1]));
      const one = await create('one');
      write(one.cwd, 'blob.bin', Buffer.from([0, 2]));
      write(path, 'blob.bin', Buffer.from([0, 3]));
      assert.deepEqual(await workspaces.update(project, 'one', one), ['blob.bin']);
      assert.deepEqual(readFileSync(join(one.cwd, 'blob.bin')), Buffer.from([0, 2]));
      assert.deepEqual(readFileSync(join(path, 'blob.bin')), Buffer.from([0, 3]));
    });

    test('a fork starts from the source copy and its base', async () => {
      const { path, create, review, apply } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'source' }));
      write(one.cwd, 'new.txt', 'new\n');
      write(path, 'a.txt', lines({ 8: 'user' }));
      const two = await create('two', { sessionId: 'one', workspace: one });
      assert.equal(read(two.cwd, 'a.txt'), lines({ 2: 'source' }));
      assert.match(git(two.folder, 'status', '--porcelain'), /^M  a\.txt\nA  new\.txt\n$/);
      const forked = await review('two', two);
      assert.deepEqual(forked.files.map(file => file.path).sort(), ['a.txt', 'new.txt']);
      assert.equal(forked.behind, true);
      await apply('two', two);
      assert.equal(read(path, 'a.txt'), lines({ 2: 'source', 8: 'user' }));
    });

    test('take merges one copy into another, conflicts marked, without touching the source or the project', async () => {
      const { path, project, workspaces, create } = setup(isGit);
      const source = await create('source');
      const target = await create('target');
      write(source.cwd, 'a.txt', lines({ 2: 'source', 8: 'source' }));
      write(source.cwd, 'new.txt', 'new\n');
      write(target.cwd, 'a.txt', lines({ 2: 'target' }));
      const before = [contents(path), contents(source.cwd)];
      const taken = await workspaces.take(project, { id: 'source', workspace: source }, { id: 'target', workspace: target });
      assert.deepEqual(taken.conflicts, ['a.txt']);
      assert.match(read(target.cwd, 'a.txt'), /^<<<<<<< [\s\S]*target[\s\S]*=======[\s\S]*source[\s\S]*>>>>>>> /m);
      assert.equal(read(target.cwd, 'new.txt'), 'new\n');
      assert.deepEqual([contents(path), contents(source.cwd)], before);
      assert.equal(await workspaces.holds(source, taken.revision), true);
      await assert.rejects(workspaces.take(project, { id: 'source', workspace: source }, { id: 'target', workspace: target }), /resolve the conflict markers/);
      write(source.cwd, 'new.txt', 'later\n');
      assert.equal(await workspaces.holds(source, taken.revision), false);
    });

    test('take keeps what only one session ignores, and fork and apply keep it too', async () => {
      const { path, project, workspaces, create, apply } = setup(isGit);
      const source = await create('source');
      const ignoring = await create('ignoring');
      const target = await create('target');
      write(source.cwd, 'build/config.ts', 'config\n');
      write(ignoring.cwd, '.gitignore', 'build/\n');
      const into = { id: 'target', workspace: target };
      for (const [id, workspace] of [
        ['source', source],
        ['ignoring', ignoring],
      ] as const)
        assert.deepEqual((await workspaces.take(project, { id, workspace }, into)).conflicts, []);
      // A fork of the merged copy has it as well, though its folder is ignored there.
      const fork = await create('fork', { sessionId: 'target', workspace: target });
      assert.equal(read(fork.cwd, 'build/config.ts'), 'config\n');
      assert.deepEqual(await workspaces.review(project, 'fork', fork).then(r => r.files.map(file => file.path).sort()), ['.gitignore', 'build/config.ts']);
      await apply('target', target);
      assert.equal(read(path, 'build/config.ts'), 'config\n');
    });

    test('a git repository made inside a copy is refused by apply and take, writing nothing', async () => {
      const { path, project, workspaces, create, apply } = setup(isGit);
      const source = await create('source');
      const target = await create('target');
      write(source.cwd, 'app/main.ts', 'x\n');
      write(source.cwd, 'b.txt', 'b\n');
      git(join(source.cwd, 'app'), 'init', '-q');
      git(join(source.cwd, 'app'), 'add', '-A');
      git(join(source.cwd, 'app'), 'commit', '-qm', 'first');
      const before = [contents(path), contents(target.cwd)];
      const refused = /git repositories of their own, so their files would be lost: app\. Remove the \.git folder/;
      await assert.rejects(apply('source', source), refused);
      await assert.rejects(workspaces.take(project, { id: 'source', workspace: source }, { id: 'target', workspace: target }), refused);
      assert.deepEqual([contents(path), contents(target.cwd)], before);
      rmSync(join(source.cwd, 'app', '.git'), { recursive: true, force: true, maxRetries: 10 });
      await apply('source', source);
      assert.equal(read(path, 'app/main.ts'), 'x\n');
    });

    test('taking a session again names what it changed since, undone work included', async () => {
      const { project, workspaces, create } = setup(isGit);
      const source = await create('source');
      const target = await create('target');
      const from = { id: 'source', workspace: source };
      const into = { id: 'target', workspace: target };
      write(source.cwd, 'a.txt', lines({ 2: 'bad' }));
      write(source.cwd, 'debug.txt', 'debug\n');
      const first = await workspaces.take(project, from, into);
      assert.deepEqual(first.changed, []);
      write(source.cwd, 'a.txt', lines());
      rmSync(join(source.cwd, 'debug.txt'));
      const second = await workspaces.take(project, from, into, first.revision);
      assert.deepEqual(second.changed, ['a.txt', 'debug.txt']);
    });

    test('conflict markers are found in a file marked -diff', async () => {
      const { project, workspaces, create, apply } = setup(isGit);
      const source = await create('source');
      const target = await create('target');
      write(source.cwd, '.gitattributes', '*.txt -diff\n');
      write(source.cwd, 'a.txt', lines({ 2: 'source' }));
      write(target.cwd, 'a.txt', lines({ 2: 'target' }));
      const taken = await workspaces.take(project, { id: 'source', workspace: source }, { id: 'target', workspace: target });
      assert.deepEqual(taken.conflicts, ['a.txt']);
      assert.match(read(target.cwd, 'a.txt'), /^<<<<<<< /m);
      assert.deepEqual(await apply('target', target), { status: 'unresolved', files: ['a.txt'] });
    });

    test('a removed copy is made again at the same path, from the project as it is then', async () => {
      const { path, workspaces, project, create, apply } = setup(isGit);
      const one = await create('one');
      write(one.cwd, 'a.txt', lines({ 2: 'session' }));
      await apply('one', one);
      // A prompt may request the same path before background cleanup finishes.
      const cleanup = workspaces.remove(project, 'one', one);
      write(path, 'later.txt', 'later\n');
      const again = await create('one');
      await cleanup;
      assert.deepEqual(again, one);
      assert.equal(read(again.cwd, 'a.txt'), lines({ 2: 'session' }));
      assert.equal(read(again.cwd, 'later.txt'), 'later\n');

      // A folder left over by a removal that failed is replaced.
      write(again.cwd, 'stale.txt', 'stale\n');
      const third = await create('one');
      assert.equal(existsSync(join(third.cwd, 'stale.txt')), false);
      // Removing needs no record of the copy, and may be repeated.
      await workspaces.remove(project, 'one');
      await workspaces.remove(project, 'one');
      assert.equal(existsSync(third.folder), false);
    });

    test('remove deletes the folder and ref, but not what a junction points to', async () => {
      const { repo, data, workspaces, project, create } = setup(isGit);
      const outside = join(data, '..', 'outside');
      write(outside, 'keep.txt', 'keep\n');
      const one = await create('one');
      symlinkSync(outside, join(one.folder, 'link'), 'junction');
      const owner = isGit ? repo : join(data, `${project.id}.git`);
      assert.match(git(owner, 'for-each-ref', 'refs/arkride'), /refs\/arkride\/one/);
      await workspaces.remove(project, 'one', one);
      assert.equal(existsSync(one.folder), false);
      assert.equal(read(outside, 'keep.txt'), 'keep\n');
      assert.equal(git(owner, 'for-each-ref', 'refs/arkride'), '');
      assert.equal(git(owner, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1);
      // Gone already is fine, anywhere else is not.
      await workspaces.remove(project, 'one', one);
      await assert.rejects(workspaces.remove(project, 'one', { folder: outside, cwd: outside }), /not a session copy/);
      assert.equal(existsSync(outside), true);
      await workspaces.forget(project);
      assert.equal(existsSync(join(data, `${project.id}.git`)), false);
      assert.equal(existsSync(repo), true);
    });
  });
}

test('Electron deletes a copy that Electron was installed in', async () => {
  const { data, project, create } = setup(false);
  const { folder } = await create('one');
  // An archive with nothing in it: the header's sizes, then `{"files":{}}`.
  const header = Buffer.from('{"files":{}}');
  const sizes = Buffer.alloc(16);
  [4, header.length + 8, header.length + 4, header.length].forEach((size, i) => sizes.writeUInt32LE(size, i * 4));
  write(folder, 'node_modules/electron/dist/resources/default_app.asar', Buffer.concat([sizes, header]));
  const script = join(data, 'remove.mjs');
  const module = pathToFileURL(join(import.meta.dirname, '../src/main/workspace.ts')).href;
  writeFileSync(script, `import { Workspaces } from ${JSON.stringify(module)};\nawait new Workspaces(${JSON.stringify(data)}).remove(${JSON.stringify(project)}, 'one');\n`);
  execFileSync(createRequire(import.meta.url)('electron') as string, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true });
  assert.equal(existsSync(folder), false);
});

test("uncommitted work is copied, and the user's HEAD, status and staged state stay as they were", async () => {
  const { repo, path, create, review, apply } = setup(true);
  write(path, 'a.txt', lines({ 2: 'staged' }));
  git(repo, 'add', 'a.txt');
  write(path, 'a.txt', lines({ 2: 'staged', 4: 'unstaged' }));
  write(path, 'untracked.txt', 'untracked\n');
  const state = () => [git(repo, 'rev-parse', 'HEAD'), git(repo, 'status', '--porcelain'), git(repo, 'diff', '--cached'), git(repo, 'stash', 'list')];
  const before = state();
  const one = await create('one');
  assert.equal(read(one.cwd, 'a.txt'), lines({ 2: 'staged', 4: 'unstaged' }));
  assert.equal(read(one.cwd, 'untracked.txt'), 'untracked\n');
  await review('one', one);
  assert.deepEqual(state(), before);
  write(one.cwd, 'a.txt', lines({ 2: 'staged', 4: 'unstaged', 8: 'session' }));
  await apply('one', one);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), before[0]);
  assert.equal(git(repo, 'diff', '--cached'), before[2]);
});

test('a plain folder too large to copy is refused until git ignores the large files', async () => {
  const { path, data, project } = setup(false);
  const workspaces = new Workspaces(data, 1024);
  write(path, 'assets/big.bin', Buffer.alloc(2048));
  await assert.rejects(workspaces.create(project, 'one'), /too much for an isolated copy/);
  assert.equal(existsSync(workspaces.folderOf('one')), false);
  write(path, '.gitignore', 'assets/\n');
  const one = await workspaces.create(project, 'one');
  assert.equal(read(one.cwd, 'a.txt'), lines());
  assert.equal(existsSync(join(one.cwd, 'assets')), false);
});

test('a project in a subfolder of a repository works in the same subfolder of the copy', async () => {
  const { repo, path, create, apply } = setup(true, { sub: 'packages/app' });
  const one = await create('one');
  assert.equal(one.cwd, join(one.folder, 'packages', 'app'));
  write(one.cwd, 'a.txt', lines({ 2: 'session' }));
  // A repository made in the project meanwhile does not take over.
  git(path, 'init', '-q');
  await apply('one', one);
  assert.equal(read(repo, 'packages/app/a.txt'), lines({ 2: 'session' }));
});

test('a repository without commits works', async () => {
  const { repo, path, create, apply } = setup(true, { commit: false });
  const one = await create('one');
  write(one.cwd, 'a.txt', lines({ 2: 'session' }));
  await apply('one', one);
  assert.equal(read(path, 'a.txt'), lines({ 2: 'session' }));
  assert.throws(() => git(repo, 'rev-parse', '--verify', '-q', 'HEAD'));
});

test('a plain folder stays with its shadow repository after git init', async () => {
  const { path, create, apply } = setup(false);
  write(path, 'node_modules/dep.js', 'dep\n');
  const one = await create('one');
  assert.equal(existsSync(join(one.cwd, 'node_modules')), false);
  write(one.cwd, 'a.txt', lines({ 2: 'session' }));
  git(path, 'init', '-q');
  await apply('one', one);
  assert.equal(read(path, 'a.txt'), lines({ 2: 'session' }));
});

test('a plain folder keeps its bytes whatever its .gitattributes say', async () => {
  const { path, create, apply } = setup(false);
  write(path, '.gitattributes', '* text=auto eol=lf ident working-tree-encoding=UTF-16\n');
  write(path, 'crlf.txt', 'one\r\ntwo\r\n$Id$\r\n');
  const one = await create('one');
  assert.equal(read(one.cwd, 'crlf.txt'), 'one\r\ntwo\r\n$Id$\r\n');
  write(one.cwd, 'crlf.txt', 'one\r\n2\r\n$Id$\r\n');
  await apply('one', one);
  assert.equal(read(path, 'crlf.txt'), 'one\r\n2\r\n$Id$\r\n');
});

test('a folder the surrounding repository ignores is treated as a plain folder', async () => {
  const { repo, path, data, project, workspaces, create, review, apply } = setup(true, { commit: false, sub: 'scratch' });
  write(repo, '.gitignore', 'scratch/\n');
  const one = await create('one');
  assert.equal(one.cwd, one.folder);
  assert.equal(read(one.cwd, 'a.txt'), lines());
  write(one.cwd, 'a.txt', lines({ 2: 'session' }));
  assert.deepEqual((await review('one', one)).files, [{ path: 'a.txt', status: 'modified', added: 1, removed: 1 }]);
  await apply('one', one);
  assert.equal(read(path, 'a.txt'), lines({ 2: 'session' }));
  await workspaces.remove(project, 'one', one);
  assert.equal(existsSync(one.folder), false);
  assert.equal(git(join(data, `${project.id}.git`), 'for-each-ref', 'refs/arkride'), '');
  assert.equal(git(repo, 'for-each-ref'), '');
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1);
});

test('a plain folder holding repositories is refused by name, leaving no copy', async () => {
  const { path, data, create } = setup(false);
  write(path, 'inner/file.txt', 'x\n');
  git(join(path, 'inner'), 'init', '-q');
  await assert.rejects(create('one'), /other git repositories: inner\. Add those as projects/);
  git(join(path, 'inner'), 'add', '-A');
  git(join(path, 'inner'), 'commit', '-qm', 'first');
  await assert.rejects(create('one'), /other git repositories: inner\. Add those as projects/);
  assert.deepEqual(
    readdirSync(data).filter(name => !name.endsWith('.git')),
    [],
  );
  rmSync(join(path, 'inner'), { recursive: true, force: true, maxRetries: 10 });
  assert.equal(read((await create('one')).cwd, 'a.txt'), lines());
});
