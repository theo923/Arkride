import type { Item, SessionInfo, SessionSnapshot, WorkspaceReview } from '../shared/types.ts';
import { mergedSessions } from './sessionOrder.ts';

export function readyForReview(sessions: SessionInfo[]) {
  const held = mergedSessions(sessions);
  return sessions.filter(s => !held.has(s.id) && !s.running && !s.needsInput && (s.hasCopy ? s.hasChanges : s.status === 'completed')).sort((a, b) => b.updatedAt - a.updatedAt);
}

export interface Anchor {
  side: 'old' | 'new';
  number: number;
}
export interface Comment extends Anchor {
  path: string;
  revision: string;
  text: string;
}
export interface ReviewNotes {
  approval?: string;
  comments: Comment[];
}

export interface DiffLines {
  lines: { text: string; anchor?: Anchor }[];
  hidden: number;
}

export function diffLines(text: string): DiffLines {
  const lines: DiffLines['lines'] = [];
  let old = 0,
    next = 0,
    hidden = 0,
    inHunk = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      inHunk = true;
    }
    if (!inHunk || !line) continue;
    if (lines.length >= 2000) {
      hidden++;
      continue;
    }
    let anchor: Anchor | undefined;
    if (line[0] === '-') anchor = { side: 'old', number: old++ };
    if (line[0] === ' ' || line[0] === '+') {
      anchor = { side: 'new', number: next++ };
      if (line[0] === ' ') old++;
    }
    lines.push({ text: line, anchor });
  }
  return { lines, hidden };
}

export function reviewPrompt(revision: string, comments: Comment[]) {
  if (!comments.length || comments.some(c => c.revision !== revision || !c.text.trim())) throw new Error('Review the current diff and replace stale or empty comments before sending.');
  return [
    `Address these review comments on revision ${revision}. Verify the changes and report any outstanding work.`,
    ...comments.map(c => `${JSON.stringify(c.path)}:${c.number} (${c.side}) — ${c.text.trim()}`),
  ].join('\n\n');
}

/** Project movement and changed open work also require a new decision, even on an unchanged tree. */
export function approvalKey(info: SessionInfo, review?: WorkspaceReview) {
  return JSON.stringify([review?.revision, info.updatedAt, info.status, info.openItems?.map(item => [item.version, item.deferred]), review?.behind, review?.conflicts, review?.unresolved]);
}

export function reviewEvidence({ agents, removed }: Pick<SessionSnapshot, 'agents' | 'removed'>) {
  const tools: { agent: string; title: string; check: boolean; tool: Extract<Item, { kind: 'tool' }> }[] = [];
  for (const { meta, items } of agents) {
    if (removed.includes(meta.id)) continue;
    for (const tool of items) {
      if (tool.kind !== 'tool' || tool.idle) continue;
      const args = tool.args;
      const command = args && typeof args === 'object' && 'command' in args && typeof args.command === 'string' ? args.command : '';
      const title = command || tool.intent || tool.name;
      const check = /\b(test|tests|pytest|jest|vitest|playwright|mocha|lint|check|verify|tsc|unittest)\b/i.test(command || tool.name);
      tools.push({ agent: meta.id, title, check, tool });
    }
  }
  return tools;
}

export function radarPaths(review: WorkspaceReview) {
  const paths = new Map<string, Set<string>>();
  function add(files: string[], reason: string) {
    for (const path of files) {
      let reasons = paths.get(path);
      if (!reasons) paths.set(path, (reasons = new Set()));
      reasons.add(reason);
    }
  }
  add(review.unresolved, 'Unresolved markers');
  add(review.conflicts, 'Project conflict');
  for (const other of review.overlaps) add(other.files, `Also edited by ${other.title || 'New session'} (${other.sessionId.slice(0, 8)})`);
  return paths;
}
