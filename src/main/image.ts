import { hash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { appendLog } from './persist.ts';

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_BYTES = 10 * 1024 * 1024;

export function imageExtension(src: unknown): string | undefined {
  if (typeof src !== 'string') return;
  for (const extension in TYPES) {
    const prefix = `data:${TYPES[extension]};base64,`;
    if (!src.startsWith(prefix)) continue;
    const length = src.length - prefix.length;
    const padding = src.endsWith('==') ? 2 : src.endsWith('=') ? 1 : 0;
    if (!length || length % 4 || (length / 4) * 3 - padding > MAX_BYTES) return;
    // Padded base64 has zero unused bits in the last digit.
    if (padding === 2 && !/[AQgw]==$/.test(src)) return;
    if (padding === 1 && !/[AEIMQUYcgkosw048]=$/.test(src)) return;
    const payload = /[A-Za-z0-9+/]+={0,2}$/y;
    payload.lastIndex = prefix.length;
    return payload.test(src) ? extension.slice(1) : undefined;
  }
}

/**
 * A picture a reply points at, as a data URL. It can be anywhere this computer reaches, network shares included;
 * the path comes from a model, so only image files are read, judged after links are resolved. Relative paths
 * start at `project`.
 */
export async function readImage(path: string, project: string) {
  const file = await realpath(resolve(project, path));
  const type = TYPES[extname(file).toLowerCase()];
  if (!type) throw new Error('Only png, jpg, gif and webp pictures are shown');
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('The picture is larger than 10 MB');
  const bytes = await readFile(file);
  if (bytes.length > MAX_BYTES) throw new Error('The picture is larger than 10 MB');
  return `data:${type};base64,${bytes.toString('base64')}`;
}

function imageFolder(folder: string, sessionId: string) {
  return join(folder, 'reply-images', hash('sha256', sessionId));
}

// A background save and the renderer can request the same picture at once.
const pending = new Map<string, Promise<string>>();

export async function readSessionImage(folder: string, sessionId: string, path: string, project: string, key: string | undefined): Promise<string> {
  if (key === undefined) return readImage(path, project);
  const directory = imageFolder(folder, sessionId);
  const file = join(directory, hash('sha256', JSON.stringify([key, path])));
  const current = pending.get(file);
  if (current) return current;
  const reading = savedImage(folder, directory, file, path, project);
  pending.set(file, reading);
  try {
    return await reading;
  } finally {
    pending.delete(file);
  }
}

async function savedImage(folder: string, directory: string, file: string, path: string, project: string) {
  try {
    const info = await stat(file);
    if (info.isFile() && info.size <= 'data:image/webp;base64,'.length + Math.ceil(MAX_BYTES / 3) * 4) {
      const src = await readFile(file, 'utf8');
      if (imageExtension(src)) return src;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') appendLog(folder, 'Could not read a saved reply picture');
  }

  const src = await readImage(path, project);
  const temp = join(directory, randomUUID());
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(temp, src, { flag: 'wx' });
    await rename(temp, file);
  } catch (error) {
    // A full or read-only disk should not hide a picture that is still available.
    appendLog(folder, `Could not save a reply picture: ${(error as NodeJS.ErrnoException).code}`);
    await rm(temp, { force: true }).catch(() => appendLog(folder, 'Could not remove an unfinished reply picture'));
  }
  return src;
}

export async function dropSessionImages(folder: string, sessionId: string) {
  const directory = imageFolder(folder, sessionId);
  const reads = [];
  for (const [file, reading] of pending) {
    if (file.startsWith(directory)) reads.push(reading);
  }
  await Promise.allSettled(reads);
  await rm(directory, { recursive: true, force: true });
}
