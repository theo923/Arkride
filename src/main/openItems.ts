import { randomUUID } from 'node:crypto';
import { itemKeys } from '../shared/itemKeys.ts';
import { parseOpenItems } from '../shared/suggestions.ts';
import type { Item, OpenItem, TodoPhase } from '../shared/types.ts';
import type { SessionRecord } from './session.ts';

type Work = Pick<SessionRecord, 'openItems' | 'pendingWork'>;

/** Only a live orchestrator checklist belongs to this run. Save it for an interrupted app as well. */
export function trackWork(record: Work, phases: TodoPhase[]) {
  const pending = phases.flatMap(phase => phase.tasks.filter(task => task.status === 'pending' || task.status === 'in_progress').map(task => task.content));
  const before = record.pendingWork;
  if (before && before.length === pending.length && pending.every((text, i) => text === before[i])) return false;
  record.pendingWork = pending;
  return true;
}

/** A change of wording or severity requires fresh acknowledgement, even for the same logical item. */
export function pinWork(record: Work, item: Omit<OpenItem, 'version'>) {
  const list = record.openItems ?? [];
  const index = list.findIndex(entry => entry.id === item.id);
  const old = list[index];
  if (old?.text === item.text && old.kind === item.kind) return;
  const next = { ...item, version: randomUUID() };
  record.openItems = old ? list.with(index, next) : [...list, next];
}

/**
 * Saving keeps the item as a to-do. Work taken up, by a run (`now`) or the message box (`draft`), leaves the list;
 * the reply or checklist of its run pins what is still unfinished.
 * A fork can share the old list: replace the item, never mutate it in place.
 */
export function chooseWork(record: Work, target: string | { source: string; text: string }, action: 'todo' | 'now' | 'draft') {
  const list = record.openItems ?? [];
  let item: OpenItem;
  let index = -1;
  if (typeof target === 'string') {
    index = list.findIndex(entry => entry.version === target);
    if (index < 0) throw new Error('The open item changed. Review it again.');
    item = { ...list[index]!, version: randomUUID() };
  } else {
    const text = target.text.trim().replace(/\s+/g, ' ');
    if (!text || text.length > 500) throw new Error('Enter a task of 1 to 500 characters.');
    if (list.some(entry => entry.text === text)) throw new Error('That task is already on the list.');
    item = { id: randomUUID(), version: randomUUID(), kind: 'unfinished', text, source: target.source };
  }
  if (action === 'todo') {
    item.deferred = true;
    record.openItems = index < 0 ? [...list, item] : list.with(index, item);
  } else closeWork(record, item.id);
  return item;
}

export function closeWork(record: Work, id: string) {
  const kept = record.openItems?.filter(item => item.id !== id);
  record.openItems = kept?.length ? kept : undefined;
}

/** An omitted item is not a resolution. Never accept resolutions from a partial reply. */
export function finishWork(record: Work, items: Item[], reply?: string) {
  const pending = record.pendingWork;
  delete record.pendingWork;
  const changes = reply ? parseOpenItems(reply) : [];
  const interrupted = reply === undefined && pending?.length === 0;
  if (!changes.length && !pending?.length && !interrupted) return;
  const keys = itemKeys(items);
  const source = changes.length ? keys[items.findLastIndex(item => item.kind === 'text' && item.text === reply)] : undefined;
  for (const change of changes) {
    if (change.kind === 'resolved') closeWork(record, change.id);
    else pinWork(record, { ...change, source });
  }
  if (!pending?.length && !interrupted) return;
  const origin = keys[items.findLastIndex(item => item.kind === 'user')];
  for (const text of pending ?? []) {
    if (!record.openItems?.some(item => item.text === text)) pinWork(record, { id: randomUUID(), kind: 'unfinished', text, source: origin });
  }
  if (interrupted) {
    pinWork(record, { id: 'interrupted-run', kind: 'unverified', text: 'The run stopped early. Check what was completed before merging.', source: origin });
  }
}

/** Checked inside the merge lock, including retries after conflict resolution. */
export function requireReview(records: Pick<SessionRecord, 'id' | 'openItems'>[], reviewed: string[]) {
  for (const record of records) {
    if (record.openItems?.some(item => !item.deferred && !reviewed.includes(`${record.id}/${item.version}`))) {
      throw new Error('Unfinished work needs review. Open Finalize again to review the current items.');
    }
  }
}
