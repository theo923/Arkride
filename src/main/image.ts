import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * A picture a reply points at, as a data URL. The path comes from a model, so only image files inside `project`
 * (where relative paths start) or one of `roots` are read, after links are resolved.
 */
export async function readImage(path: string, project: string, roots: string[]) {
  const full = resolve(project, path);
  // Even looking up a network path would hand this user's credentials to whoever it names.
  if (full.startsWith('\\\\') && !project.startsWith('\\\\')) throw new Error('Network paths are not shown');
  const file = await realpath(full);
  const type = TYPES[extname(file).toLowerCase()];
  if (!type) throw new Error('Only png, jpg, gif and webp pictures are shown');
  const allowed = await Promise.all([project, ...roots].map(root => realpath(root).catch(() => null)));
  const inside = allowed.some(root => {
    if (root === null) return false;
    const rest = relative(root, file);
    return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
  });
  if (!inside) throw new Error('The picture is outside the project and the temporary folders');
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('The picture is larger than 10 MB');
  return `data:${type};base64,${(await readFile(file)).toString('base64')}`;
}
