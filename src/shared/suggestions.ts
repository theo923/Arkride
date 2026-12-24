import type { OpenItem } from './types.ts';

// The blocks at the end of an orchestrator's reply. Only this file knows how they are written.
export const OPEN_ITEMS_LANG = 'arkride-open-items';

/** The info string of the fenced block that holds them, one `- idea` per line. */
export const SUGGESTIONS_LANG = 'arkride-suggestions';

/** The info string of the fenced block that says what the run got done. */
export const SUMMARY_LANG = 'arkride-summary';

/** The info string of the fenced block that renames the session. */
export const TITLE_LANG = 'arkride-title';

/** The languages of all these blocks, which Arkride shows itself and never as code. */
export const BLOCK_LANGS: ReadonlySet<string> = new Set([SUGGESTIONS_LANG, SUMMARY_LANG, TITLE_LANG, OPEN_ITEMS_LANG]);

/**
 * Every top-level fence with its info word and body. All of them are matched, so one quoted inside another is not
 * taken for real. A block still open at the end runs to the end, as Markdown has it.
 */
const FENCE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})[ \t]*(\S*)[^\n]*\n?((?:(?! {0,3}\1[`~]*[ \t\r]*$)[^\n]*\n?)*)( {0,3}\1[^\n]*\n?)?/gm;

/** The lines of the reply's last block of `language`, without list markers; none without a block. */
function blockLines(reply: string, language: string): string[] {
  const block = [...reply.matchAll(FENCE)].findLast(match => match[2] === language);
  if (!block) return [];
  return block[3]!
    .split('\n')
    .map(line => line.trim().replace(/^(?:[-*]|\d+[.)])(?:\s+|$)/, ''))
    .filter(Boolean);
}

/** A missing or truncated block cannot clear earlier work. */
export function parseOpenItems(reply: string) {
  const updates: (Pick<OpenItem, 'id' | 'kind' | 'text'> | { id: string; kind: 'resolved' })[] = [];
  if (!reply.includes(OPEN_ITEMS_LANG)) return updates;
  const block = [...reply.matchAll(FENCE)].findLast(match => match[2] === OPEN_ITEMS_LANG);
  if (!block) return updates;
  const closed = !!block[4];
  for (const line of block[3]!.split('\n')) {
    const match = /^(?:- )?(unfinished|blocked|unverified|resolved) ([\w-]{1,64})(?:\s+(.+))?$/.exec(line.trim());
    if (!match) continue;
    const [, kind, id, text] = match;
    if (kind === 'resolved') {
      if (closed && !text) updates.push({ id: id!, kind });
    } else if (text && (kind === 'unfinished' || kind === 'blocked' || kind === 'unverified')) {
      updates.push({ id: id!, kind, text: text.slice(0, 500) });
    }
  }
  return updates;
}

/** The ideas of the reply's last block, at most 3; none without a block. */
export function parseSuggestions(reply: string): string[] {
  return blockLines(reply, SUGGESTIONS_LANG).slice(0, 3);
}

/** The text of the reply's last summary block on one line, at most 240 characters. */
export function parseSummary(reply: string): string | undefined {
  return blockLines(reply, SUMMARY_LANG).join(' ').slice(0, 240) || undefined;
}

/** The first line of the reply's last title block, at most 80 characters. */
export function parseTitle(reply: string): string | undefined {
  return blockLines(reply, TITLE_LANG)[0]?.slice(0, 80);
}

/** The reply as the user reads it: Arkride shows what is in the blocks itself. */
export function withoutBlocks(reply: string): string {
  return reply.replace(FENCE, (block, _fence, lang) => (BLOCK_LANGS.has(lang) ? '' : block)).trimEnd();
}
