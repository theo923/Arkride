// `dist/build.json` tells a running Arkride that a newer build is ready: removed before a build, written after it.
// Its time is when the build started, so that a file saved while it ran counts as changed after it.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const file = join(repo, 'dist', 'build.json');
const started = join(repo, 'dist', 'build.started');

if (process.argv.includes('--clear')) {
  rmSync(file, { force: true });
  mkdirSync(join(repo, 'dist'), { recursive: true });
  writeFileSync(started, String(Date.now()));
} else {
  const { build } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const release = resolve(repo, process.env.ARKRIDE_RELEASE || build.directories.output);
  writeFileSync(`${file}.new`, JSON.stringify({ builtAt: Number(readFileSync(started, 'utf8')), repo, release }));
  renameSync(`${file}.new`, file);
  rmSync(started);
}
