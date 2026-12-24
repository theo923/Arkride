import { basename, resolve } from 'node:path';
import type { Project } from '../shared/types.ts';
import type { SessionRecord } from './session.ts';

/** A project taken out of the list, with the sessions that come back with it. */
export interface ArchivedProject {
  project: Project;
  sessions: SessionRecord[];
}

/**
 * What adding the folder `path` brings back: the project archived from there, else one whose folder had the same name,
 * `moved` then. The one archived last wins.
 */
export function findArchived(archived: ArchivedProject[], path: string) {
  // Windows and macOS file names do not differ by case alone.
  const added = resolve(path).toLowerCase();
  const exact = archived.findLast(entry => resolve(entry.project.path).toLowerCase() === added);
  if (exact) return { entry: exact, moved: false };
  // A drive's root has no name to go by.
  const name = basename(added);
  const named = name ? archived.findLast(entry => basename(resolve(entry.project.path).toLowerCase()) === name) : undefined;
  return named && { entry: named, moved: true };
}
