/*
 * What each composer holds unsent, by its draft key: the session, `session/worker` or, before a session, the project.
 * In memory only, so private text and pictures never reach the disk.
 */
import type { BrowserTab } from '../shared/browser.ts';
import type { ImageAttachment } from '../shared/types.ts';
import type { Walk } from './recall.ts';

export interface DraftFile {
  name: string;
  /** Where omp's agents open it. */
  path?: string;
  /** What an Open WebUI worker gets instead; missing while the file is being read. */
  text?: string;
}

export interface Draft {
  text: string;
  /** `data` stays empty while the file is being read. */
  images: ImageAttachment[];
  /** The attached files that are not pictures. */
  files: DraftFile[];
  /** The attached browser tabs, as they were then. */
  tabs: BrowserTab[];
  /** Messages ask for a web search until this is turned off. */
  search: boolean;
  /** Set while Up and Down go through what was sent before; it keeps the draft they set aside. */
  walk: Walk<ImageAttachment> | null;
  /** Messages not yet accepted: a rejected one comes back. */
  sending: number;
}

export type Message = Pick<Draft, 'text' | 'images' | 'files' | 'tabs'>;

const EMPTY: Draft = { text: '', images: [], files: [], tabs: [], search: false, walk: null, sending: 0 };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
/** By key, what lets go of the tile held for its draft. */
const releases = new Map<string, () => void>();
let hold: (key: string) => () => void = () => () => {};

/** `tile` keeps the tile of a key until the function it returns is called. */
export function holdDraftTiles(tile: typeof hold) {
  hold = tile;
}

export function subscribeDrafts(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The same object until the draft changes. */
export const readDraft = (key: string) => drafts.get(key) ?? EMPTY;

function write(key: string, draft: Draft) {
  if (draft.text || draft.images.length || draft.files.length || draft.tabs.length || draft.search || draft.walk || draft.sending) drafts.set(key, draft);
  else drafts.delete(key);
  const unsent = draft.text.trim() !== '' || draft.images.length > 0 || draft.files.length > 0 || draft.tabs.length > 0 || draft.sending > 0;
  const release = releases.get(key);
  if (unsent && !release) releases.set(key, hold(key));
  else if (!unsent && release) {
    releases.delete(key);
    release();
  }
  for (const listener of listeners) listener();
}

export function editDraft(key: string, change: (draft: Draft) => Partial<Draft>) {
  const draft = readDraft(key);
  write(key, { ...draft, ...change(draft) });
}

/** Takes the message out to be sent; give it to `endSend` if it is refused. With `textOnly` the attachments stay. */
export function beginSend(key: string, textOnly = false): Message {
  const { text, images, files, tabs, search, sending } = readDraft(key);
  write(key, { text: '', images: textOnly ? images : [], files: textOnly ? files : [], tabs: textOnly ? tabs : [], search, walk: null, sending: sending + 1 });
  return textOnly ? { text, images: [], files: [], tabs: [] } : { text, images, files, tabs };
}

/** A refused message goes back, above whatever was typed since. */
export function endSend(key: string, refused?: Message) {
  const draft = drafts.get(key);
  // Dropped meanwhile: what it belonged to is gone.
  if (!draft?.sending) return;
  const sending = draft.sending - 1;
  if (!refused) return write(key, { ...draft, sending });
  const text = !draft.text.trim() ? refused.text : refused.text ? `${refused.text}\n${draft.text}` : draft.text;
  // The same path or tab may have been attached again meanwhile.
  const files = [...refused.files, ...draft.files.filter(file => !file.path || !refused.files.some(other => other.path === file.path))];
  const tabs = [...refused.tabs, ...draft.tabs.filter(tab => !refused.tabs.some(other => other.id === tab.id))];
  write(key, { text, images: [...refused.images, ...draft.images], files, tabs, search: draft.search, walk: null, sending });
}

/** For a removed worker, session or project, with the workers below it. */
export function dropDrafts(owner: string) {
  for (const key of drafts.keys()) {
    if (key === owner || key.startsWith(`${owner}/`) || key.startsWith(`${owner}.`)) write(key, EMPTY);
  }
}
