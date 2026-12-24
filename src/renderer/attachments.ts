/*
 * How the files and tabs of a draft reach the agent: omp's opens them by path or tab id, Open WebUI gets a file's text in the message.
 */
import type { BrowserTab } from '../shared/browser.ts';
import type { DraftFile, Message } from './drafts.ts';

export const SEARCH_LINE = 'Search the web for current information before answering.';
const MAX_TEXT_BYTES = 200 * 1024;

/** The file's text, for an agent that cannot open it; rejects what is not a small UTF-8 text file. */
export async function readText(file: Blob & { name: string }) {
  if (file.size <= MAX_TEXT_BYTES) {
    const bytes = await file.arrayBuffer();
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      // Binary files can be valid UTF-8, but hold zeros.
      if (!text.includes('\0')) return text;
    } catch {
      // Not UTF-8: refused below.
    }
  }
  throw new Error(`Cannot attach ${file.name}: Open WebUI workers take images and UTF-8 text files up to 200 KB`);
}

/** A fence longer than any run of backticks inside, so the file cannot end its own block. */
function fileBlock({ name, text = '' }: DraftFile) {
  const fence = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), run => run[0].length + 1)));
  return `Attached file ${name}:\n${fence}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`;
}

/**
 * The tabs a message goes with: with `follow`, the one the user is looking at, then the pinned ones.
 * Each shows what it does by now; a closed one stays as it was.
 */
export function attachedTabs(pinned: BrowserTab[], open: BrowserTab[], follow: boolean) {
  const current = follow ? open.find(tab => tab.current) : undefined;
  const tabs = pinned.filter(tab => tab.id !== current?.id).map(tab => open.find(other => other.id === tab.id) ?? tab);
  return current ? [current, ...tabs] : tabs;
}

const tabStart = (id: number) => `Attached browser tab, use it with \`browser_tab\`: tabId ${id} `;

/** The page chooses its title: quoted on one line and cut, it cannot pass for the user's words. */
const tabLine = ({ id, title, url }: BrowserTab) => `${tabStart(id)}${JSON.stringify(title.replace(/\s+/g, ' ').trim().slice(0, 200))} ${url}`;

/** The text that is sent for a draft's message. */
export function outgoing({ text, images, files, tabs }: Message, search: boolean) {
  const attached = files.length ? 'file(s)' : images.length > 1 ? 'images' : images.length ? 'image' : 'browser tab(s)';
  const body = text.trim() || `Look at the attached ${attached}.`;
  // A message taken back from the queue already has the lines for its tabs and search.
  const added = tabs.filter(tab => !body.includes(tabStart(tab.id)));
  const lines = [...files.map(file => (file.path ? `Attached file, open it with \`read\`: ${file.path}` : fileBlock(file))), ...added.map(tabLine)];
  // A command's arguments are its own.
  if (search && !body.startsWith('/') && !body.includes(SEARCH_LINE)) lines.unshift(SEARCH_LINE);
  return lines.length ? `${body}\n\n${lines.join('\n')}` : body;
}
