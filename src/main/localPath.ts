import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Shell } from 'electron';

const windows = process.platform === 'win32';

function checkLocal(path: string) {
  // Reject before normalization or filesystem access: even a lookup can send credentials to a network host.
  if (/^\s*(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(path)) throw new Error('Network and device paths are not allowed');
  if (!path.trim() || /[\x00-\x1f\x7f-\x9f]/.test(path)) throw new Error('Invalid local path');
  const tail = windows ? path.replace(/^[a-z]:[\\/]/i, '') : path;
  if (tail.includes(':')) throw new Error('Only local paths are allowed');
  if (windows && tail.split(/[\\/]/).some(part => /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part))) {
    throw new Error('Device paths are not allowed');
  }
}

function destination(href: string) {
  if (typeof href !== 'string') throw new Error('Invalid local path');
  // Keep the leading slash so an encoded second separator cannot turn a file URL into a UNC path.
  const url = /^file:\/\/(?:localhost)?(?=\/)/i.exec(href);
  let path = decodeURIComponent(url ? href.slice(url[0].length) : href);
  if (url && windows && /^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  checkLocal(path);
  return path;
}

function inside(root: string, path: string) {
  const rest = relative(root, path);
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** Model-written links can open folders but must never launch a file or its associated application. */
export async function openLocalPath(href: string, project: string, temp: string, shell: Pick<Shell, 'openPath' | 'showItemInFolder'>) {
  const path = destination(href);
  checkLocal(project);
  const full = resolve(project, path);
  checkLocal(full);
  const root = inside(project, full) ? project : temp;
  checkLocal(root);
  if (!inside(root, full)) throw new Error('The path is outside the project and temporary folder');
  const canonical = await realpath(root);
  checkLocal(canonical);
  const target = await realpath(full);
  checkLocal(target);
  if (!inside(canonical, target)) throw new Error('The path is outside the project and temporary folder');
  const info = await stat(target);
  if (info.isFile()) return shell.showItemInFolder(target);
  if (!info.isDirectory()) throw new Error('Not a regular file or folder');
  const error = await shell.openPath(target);
  if (error) throw new Error(error);
}
