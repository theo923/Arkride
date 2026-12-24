/*
 * What Up and Down recall in a composer: the texts sent in a project, oldest first, as omp's own prompt history.
 */

export const LIMIT = 100;
const KEY = 'recall';
/** Commands whose arguments may be secrets, queued or not: recalled while Arkride runs, never written to disk. */
const SECRET = /^(?:\/queue[\s:]+)*\/(mcp[\s:]+add|secrets)(?![\w-])/;

export function remember(list: string[], text: string) {
  return list.at(-1) === text ? list : [...list, text].slice(-LIMIT);
}

/** What of `list` may be written to disk. */
export const persistable = (list: string[]) => list.filter(text => !SECRET.test(text)).reduce(remember, []);

/** The project's list; with nothing stored for it yet, `seed`, the current session's own messages. */
export const startList = (list: string[] | undefined, seed: string[]) => list ?? seed.reduce(remember, []);

export interface Draft<Image> {
  text: string;
  images: Image[];
}

/** Where a recall stands: the list as it was at the first Up, and the unsent draft it set aside. */
export interface Walk<Image> {
  list: string[];
  index: number;
  draft: Draft<Image>;
}

/** One message older (-1) or newer (1); past the newest the draft comes back. Null when there is nowhere to go. */
export function step<Image>(walk: Walk<Image> | null, by: -1 | 1, list: string[], draft: Draft<Image>): { walk: Walk<Image> | null; value: Draft<Image> } | null {
  if (!walk && by > 0) return null;
  const from = walk ?? { list, index: list.length, draft };
  const index = from.index + by;
  if (index < 0) return null;
  if (index >= from.list.length) return { walk: null, value: from.draft };
  return { walk: { ...from, index }, value: { text: from.list[index]!, images: [] } };
}

/** By project id; read from disk at first use. */
let lists: Record<string, string[]> | undefined;

function write(all: Record<string, string[]>) {
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).map(([id, list]) => [id, persistable(list)]))));
}

function read() {
  if (lists) return lists;
  lists = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string[]>;
  // A list on disk may hold what an earlier filter let through.
  let dropped = false;
  for (const [id, list] of Object.entries(lists)) {
    const clean = persistable(list);
    dropped ||= clean.length < list.length;
    lists[id] = clean;
  }
  if (dropped) write(lists);
  return lists;
}

export const recallList = (projectId: string, seed: string[]) => startList(read()[projectId], seed);

/** Adds an accepted message. `projects` are those that exist: the others' lists are dropped. */
export function addSent(projectId: string, text: string, seed: string[], projects: string[]) {
  const all = read();
  all[projectId] = remember(startList(all[projectId], seed), text);
  for (const id of Object.keys(all)) if (!projects.includes(id)) delete all[id];
  write(all);
}
