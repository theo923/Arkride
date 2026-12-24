// Builds this platform's installers (macOS, else Windows), then writes `release/build.json`, which offers them to a running Arkride.
// With `--public`, for installers to give away: they carry no folder of this machine, and are not offered to a running Arkride.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { build, Platform } from 'electron-builder';
import { filesNaming, withPublicStamp } from './public.ts';

const repo = resolve(import.meta.dirname, '..');
const publicBuild = process.argv.includes('--public');
const local = join(repo, 'dist', 'build.json');
const { builtAt, release } = JSON.parse(readFileSync(local, 'utf8'));
const stamp = join(release, 'build.json');
mkdirSync(release, { recursive: true });
rmSync(stamp, { force: true });

// A running portable Arkride locks its exe: Windows lets it be renamed, not overwritten.
for (const name of readdirSync(release)) {
  const file = join(release, name);
  try {
    if (name.endsWith('.old')) rmSync(file);
    else if (name.endsWith('.exe')) closeSync(openSync(file, 'r+'));
  } catch {
    if (name.endsWith('.exe')) renameSync(file, `${file}.${Date.now()}.old`);
  }
}

// `ARKRIDE_BUILD_CONFIG` (JSON) overrides the builder configuration, for a throwaway variant next to the real app.
const mac = process.platform === 'darwin';
const pack = () =>
  build({
    targets: (mac ? Platform.MAC : Platform.WINDOWS).createTarget(),
    publish: 'never',
    config: { ...JSON.parse(process.env.ARKRIDE_BUILD_CONFIG || '{}'), directories: { output: release, buildResources: 'build' } },
  });

if (publicBuild) {
  await withPublicStamp(local, () => {
    // `dist` and `package.json` are the `files` of the builder configuration.
    const named = filesNaming(repo, ['dist', 'package.json'], [repo, homedir()]);
    if (named.length) throw new Error(`These files name the source or home folder, so nothing was packaged: ${named.join(', ')}`);
    return pack();
  });
} else {
  const artifacts = await pack();
  const exes = artifacts.filter(file => file.endsWith('.exe'));
  const portable = exes.find(file => basename(file).includes('Portable'));
  // macOS has one disk image per architecture: this machine's is the one a running Arkride can switch to.
  const setup = mac ? artifacts.find(file => file.endsWith(`-${process.arch}.dmg`)) : exes.find(file => basename(file).includes('Setup'));
  writeFileSync(`${stamp}.new`, JSON.stringify({ builtAt, setup, portable }));
  renameSync(`${stamp}.new`, stamp);
}
