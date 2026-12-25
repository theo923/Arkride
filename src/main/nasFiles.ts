import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, link, lstat, mkdir, open, readdir, statfs, unlink } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

function segments(path: string) {
  const parts = path ? path.split('/') : [];
  if (parts.some(part => !part.trim() || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) throw new Error('Choose a path inside Projects.');
  return parts;
}

// On the NAS, anchor each lookup to an open directory, never following a link across a concurrent rename.
async function directory(root: string, parts: string[], create = false) {
  let path = resolve(root);
  if (process.platform !== 'linux') {
    for (const part of parts) {
      path = join(path, part);
      if (create) await ensureFolder(path);
      if (!(await lstat(path)).isDirectory()) throw new Error('Not a project directory.');
    }
    return { path, handle: undefined };
  }
  const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY;
  let handle = await open(path, flags);
  try {
    for (const part of parts) {
      const child = `/proc/self/fd/${handle.fd}/${part}`;
      if (create) await ensureFolder(child);
      const next = await open(child, flags);
      await handle.close();
      handle = next;
    }
    return { path: `/proc/self/fd/${handle.fd}`, handle };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function ensureFolder(path: string) {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

export async function nasFiles(root: string, action: string, path: string, request: IncomingMessage, response: ServerResponse) {
  const parts = segments(path);
  const name = action === 'list' ? '' : parts.pop();
  if (name === undefined) throw new Error('Choose a name.');
  const dir = await directory(root, parts, action === 'upload');
  try {
    const target = join(dir.path, name);
    switch (action) {
      case 'list': {
        const [entries, space, writable] = await Promise.all([
          readdir(dir.path, { withFileTypes: true }),
          statfs(dir.path),
          access(dir.path, constants.W_OK | constants.X_OK).then(
            () => true,
            () => false,
          ),
        ]);
        return {
          path: join(root, ...parts),
          available: space.bavail * space.bsize,
          writable,
          entries: entries
            .filter(e => e.isDirectory() || e.isFile())
            .map(e => ({ name: e.name, folder: e.isDirectory() }))
            .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)),
        };
      }
      case 'mkdir':
        await mkdir(target);
        break;
      case 'clone': {
        const remote = decodeURIComponent(String(request.headers['x-repository']));
        const url = new URL(remote);
        if (url.protocol !== 'https:' || url.username || url.password || !remote.startsWith('https://')) throw new Error('Use an HTTPS repository URL without credentials.');
        await mkdir(target);
        const destination = await directory(root, [...parts, name]);
        try {
          await promisify(execFile)('git', ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'clone', '--quiet', '--', remote, '.'], {
            cwd: destination.path,
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
            timeout: 300000,
          });
        } catch {
          throw new Error('Clone failed. Check repository access and storage. The new folder may contain partial files.');
        } finally {
          await destination.handle?.close();
        }
        break;
      }
      case 'upload': {
        const temp = join(dir.path, `.upload-${randomUUID()}`);
        try {
          await pipeline(request, createWriteStream(temp, { flags: 'wx' }));
          await link(temp, target);
        } finally {
          await unlink(temp).catch(() => {});
        }
        break;
      }
      case 'file':
      case 'preview': {
        if (!(await lstat(target)).isFile()) throw new Error('Select a regular file.');
        const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        try {
          const info = await file.stat();
          if (!info.isFile()) throw new Error('Select a regular file.');
          if (action === 'preview' && info.size > 16 * 1024 * 1024) throw new Error('Preview limited to 16 MiB. Download the file instead.');
          response.setHeader('Content-Type', 'application/octet-stream');
          response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
          if (info.size) await pipeline(file.createReadStream({ end: info.size - 1, autoClose: false }), response);
          else response.end();
        } finally {
          await file.close();
        }
        return;
      }
      default:
        throw new Error('Unknown file operation.');
    }
    return { ok: true };
  } finally {
    await dir.handle?.close();
  }
}
