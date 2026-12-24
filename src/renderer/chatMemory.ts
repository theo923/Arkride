/*
 * How each chat was left, kept in localStorage. Every key starts with its owner: the session, or `session/agent`.
 * Ids, offsets, flags and hashes only: never message text, and drafts stay in memory (drafts.ts).
 */
import { useReducer } from 'react';
import type { Layout } from './store.ts';

/** The first item in view of a transcript left away from its end, and where its top was. */
export interface Anchor {
  /** As `itemKeys` names it. */
  key: string;
  offset: number;
}

/** By session, the last viewed one last. */
export const views = new Map<string, { layout: Layout; workerId: string | null }>();
/** By transcript; none for one that follows its end. */
export const anchors = new Map<string, Anchor>();
/** `scrollTop` of the boxes inside a transcript and of a session's tiles; `end` for one left at its end. */
export const boxes = new Map<string, number | 'end'>();
const kept = new Map<string, unknown>();

const MAPS: Record<string, Map<string, unknown>> = { views, anchors, boxes, kept };
/** Entries in each map; the longest untouched go first. */
const LIMIT = 1000;

const saved = JSON.parse(globalThis.localStorage?.getItem('chat') ?? '{}') as Record<string, [string, unknown][]>;
for (const [name, map] of Object.entries(MAPS)) for (const [key, value] of saved[name] ?? []) map.set(key, value);

let pending: NodeJS.Timeout | number | undefined;

/** Writes what changed now rather than shortly. */
export function flush() {
  clearTimeout(pending);
  pending = undefined;
  globalThis.localStorage?.setItem('chat', JSON.stringify(Object.fromEntries(Object.entries(MAPS).map(([name, map]) => [name, [...map]]))));
}

/** Scrolling changes things many times a second. */
function changed() {
  pending ??= setTimeout(flush, 500);
}

globalThis.addEventListener?.('pagehide', () => {
  if (pending !== undefined) flush();
});

/** Keeps `value` under `key`; undefined forgets it. */
export function remember<V>(map: Map<string, V>, key: string, value: V | undefined) {
  const known = map.delete(key);
  if (value !== undefined) {
    map.set(key, value);
    if (map.size > LIMIT) map.delete(map.keys().next().value!);
  } else if (!known) return;
  changed();
}

/** A fold the user opened or closed: state that survives remounts and restarts. For flags only, as it goes to disk. */
export function useKept<T>(key: string, initial: T): [T, (value: T) => void] {
  const [, render] = useReducer((count: number) => count + 1, 0);
  const value = kept.has(key) ? (kept.get(key) as T) : initial;
  return [
    value,
    next => {
      remember(kept, key, next);
      render();
    },
  ];
}

function forget(gone: (key: string) => boolean) {
  for (const map of Object.values(MAPS)) {
    for (const key of map.keys()) if (gone(key) && map.delete(key)) changed();
  }
}

/** For a removed worker or session, with what is below it. */
export function forgetChat(owner: string) {
  forget(key => key === owner || key.startsWith(`${owner}/`) || key.startsWith(`${owner}.`) || key.startsWith(`${owner}:`));
}

/** Drops what belongs to no session in `ids`, such as one removed while the app was closed. */
export function keepSessions(ids: Set<string>) {
  forget(key => !ids.has(key.split(/[/:]/, 1)[0]!));
}
