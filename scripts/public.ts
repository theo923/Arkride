// What `npm run dist:public` adds: nothing that goes into the package may name this machine's folders.
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { BuildStamp } from '../src/main/update.ts';

/**
 * The files among `entries` (files or folders, relative to `root`) that contain one of the `privatePaths`,
 * written with either slash or JSON-escaped, in any letter case.
 */
export function filesNaming(root: string, entries: string[], privatePaths: string[]): string[] {
  const needles = privatePaths.flatMap(path => {
    const forward = path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    return [forward, forward.replaceAll('/', '\\'), forward.replaceAll('/', '\\\\'), forward.replaceAll('/', '\\/')];
  });
  const files = entries.flatMap(entry => {
    const path = join(root, entry);
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path, { recursive: true, withFileTypes: true })
      .filter(found => found.isFile())
      .map(found => join(found.parentPath, found.name));
  });
  return files
    .filter(file => {
      const text = readFileSync(file, 'utf8').toLowerCase();
      return needles.some(needle => text.includes(needle));
    })
    .map(file => relative(root, file).replaceAll('\\', '/'));
}

/** Runs `run` while the build stamp in `file` holds only its time, then puts the local stamp back. */
export async function withPublicStamp<T>(file: string, run: () => Promise<T>): Promise<T> {
  const local = readFileSync(file, 'utf8');
  // A running Arkride reads the stamp: it is replaced whole.
  const put = (text: string) => {
    writeFileSync(`${file}.new`, text);
    renameSync(`${file}.new`, file);
  };
  const { builtAt }: BuildStamp = JSON.parse(local);
  put(JSON.stringify({ builtAt }));
  try {
    return await run();
  } finally {
    put(local);
  }
}
