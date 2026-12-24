import type { SessionInfo } from '../shared/types.ts';

/** The sessions whose work is merged into the project or on its way there: those show a tick instead of the idle mark. */
export function mergedSessions(sessions: SessionInfo[]) {
  const merged = new Map<string, 'Finalized' | 'Being merged'>();
  for (const entry of sessions) {
    if (entry.finalizing || entry.mergingFiles || entry.inBatch) merged.set(entry.id, 'Being merged');
    else if (entry.finalized) merged.set(entry.id, 'Finalized');
    if (entry.hasCopy) for (const id of entry.mergeSources ?? []) merged.set(id, 'Being merged');
  }
  return merged;
}

/**
 * What "Finalize all" of a project is about: its copies with something to finalize (`changed`), how many of those are
 * `working`, and the `ready` ones it sends. A merge session finalizes itself and its sources, so those are not ready.
 * `merging`: a merge session holds some of the changes back.
 */
export function finalizable(sessions: SessionInfo[], projectId: string) {
  const copies = sessions.filter(entry => entry.projectId === projectId && entry.hasCopy);
  // One with no changes yet still holds its sources.
  const reserved = new Set(copies.flatMap(entry => entry.mergeSources ?? []));
  const changed = copies.filter(entry => entry.hasChanges);
  const held = (entry: SessionInfo) => !!entry.mergeSources || reserved.has(entry.id);
  return {
    changed,
    working: changed.filter(entry => entry.running).length,
    ready: changed.filter(entry => !entry.finalizing && !entry.running && !held(entry)),
    merging: changed.some(held),
  };
}

/**
 * How the sidebar lists the sessions. `greyed`: merged or being merged, until new work starts in one; those go last.
 * `byProject` holds every session of a project, `roots` those listed on their own, `children` those grouped under the
 * session that merges or merged them. Each list is newest first.
 */
export function sidebarSessions(sessions: SessionInfo[]) {
  const byProject = new Map<string, SessionInfo[]>();
  const greyed = new Set<string>();
  const parents = new Map<string, string>();
  for (const entry of sessions) {
    const group = byProject.get(entry.projectId);
    if (group) group.push(entry);
    else byProject.set(entry.projectId, [entry]);
    if (entry.finalizing || entry.mergingFiles || entry.inBatch || entry.finalized) greyed.add(entry.id);
    if (entry.mergedInto) parents.set(entry.id, entry.mergedInto);
  }
  // A merge under way outranks the one that finalized a session before.
  for (const entry of sessions) {
    if (!entry.hasCopy || !entry.mergeSources) continue;
    greyed.add(entry.id);
    for (const id of entry.mergeSources) {
      greyed.add(id);
      parents.set(id, entry.id);
    }
  }
  const roots = new Map<string, SessionInfo[]>();
  const children = new Map<string, SessionInfo[]>();
  for (const [projectId, group] of byProject) {
    group.sort((a, b) => Number(greyed.has(a.id)) - Number(greyed.has(b.id)) || b.updatedAt - a.updatedAt);
    const ids = new Set(group.map(entry => entry.id));
    roots.set(
      projectId,
      group.filter(entry => {
        const parent = parents.get(entry.id);
        // A merge session that was removed leaves its sessions on their own.
        if (parent === undefined || !ids.has(parent)) return true;
        const siblings = children.get(parent);
        if (siblings) siblings.push(entry);
        else children.set(parent, [entry]);
        return false;
      }),
    );
  }
  return { byProject, roots, children, parents, greyed };
}
