import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizable, mergedSessions, sidebarSessions } from '../src/renderer/sessionOrder.ts';
import type { SessionInfo } from '../src/shared/types.ts';

function session(id: string, updatedAt: number, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    updatedAt,
    title: id,
    projectId: 'p',
    status: 'idle',
    needsInput: false,
    running: false,
    hasCopy: true,
    hasChanges: false,
    finalizing: false,
    mergingFiles: false,
    inBatch: false,
    planner: { model: '', thinking: '' },
    workers: [],
    approval: 'yolo',
    ...overrides,
  };
}

test('finalize all offers only copies with changes, and none that a merge holds', () => {
  const summary = (sessions: SessionInfo[]) => {
    const { changed, working, ready, merging } = finalizable(sessions, 'p');
    return { changed: changed.map(entry => entry.id), working, ready: ready.map(entry => entry.id), merging };
  };
  const unchanged = [session('empty', 1), session('busy', 2, { running: true }), session('gone', 3, { hasCopy: false })];
  assert.deepEqual(summary(unchanged), { changed: [], working: 0, ready: [], merging: false });
  const changed = { hasChanges: true };
  assert.deepEqual(summary([...unchanged, session('done', 4, changed), session('active', 5, { ...changed, running: true }), session('other', 6, { ...changed, projectId: 'q' })]), {
    changed: ['done', 'active'],
    working: 1,
    ready: ['done'],
    merging: false,
  });
  // The merge session has changed nothing yet, and still holds its source.
  assert.deepEqual(summary([session('source', 1, changed), session('merge', 2, { mergeSources: ['source'] })]), { changed: ['source'], working: 0, ready: [], merging: true });
});

test('finalized sessions and those being merged are ticked, not the merge session itself', () => {
  const merged = mergedSessions([
    session('done', 1, { hasCopy: false, finalized: true }),
    session('source', 2),
    session('merge', 3, { mergeSources: ['source'] }),
    session('saving', 4, { mergingFiles: true }),
    session('plain', 5),
  ]);
  assert.deepEqual(Object.fromEntries(merged), { done: 'Finalized', source: 'Being merged', saving: 'Being merged' });
});

test('only affected sessions move down, including a source listed before its merge owner', () => {
  const entries = [
    session('source', 6),
    session('old', 1),
    session('other', 7, { projectId: 'q' }),
    session('merge', 5, { mergeSources: ['source'] }),
    session('active', 2),
    session('queued', 3, { inBatch: true }),
    session('saving', 4, { mergingFiles: true }),
    session('resolving', 8, { finalizing: true }),
  ];
  const { byProject, greyed } = sidebarSessions(entries);
  assert.deepEqual(
    byProject.get('p')?.map(entry => entry.id),
    ['active', 'old', 'resolving', 'source', 'merge', 'saving', 'queued'],
  );
  assert.deepEqual(
    byProject.get('q')?.map(entry => entry.id),
    ['other'],
  );
  assert.deepEqual(greyed, new Set(['source', 'merge', 'saving', 'queued', 'resolving']));
});

test('a merged session stays grey at the bottom, grouped under its merge session', () => {
  const done = { hasCopy: false, finalized: true };
  const merge = session('merge', 4, done);
  const source = session('source', 3, { ...done, mergedInto: 'merge' });
  const nested = session('nested', 2, { ...done, mergedInto: 'source' });
  const fresh = session('fresh', 1);
  const { roots, children, parents, greyed } = sidebarSessions([source, nested, merge, fresh]);
  assert.deepEqual(roots.get('p'), [fresh, merge]);
  assert.deepEqual(children.get('merge'), [source]);
  assert.deepEqual(children.get('source'), [nested]);
  assert.equal(parents.get('nested'), 'source');
  assert.deepEqual(greyed, new Set(['merge', 'source', 'nested']));

  // With the merge session removed, its sessions are listed on their own, still grey.
  assert.deepEqual(sidebarSessions([source, fresh]).roots.get('p'), [fresh, source]);

  // New work clears both marks, see `Session.#unfinalize`: back to the top and out of the group.
  const retriggered = session('source', 9);
  const after = sidebarSessions([retriggered, merge, fresh]);
  assert.deepEqual(after.roots.get('p'), [retriggered, fresh, merge]);
  assert.equal(after.children.size, 0);
});

test('a merge under way groups its sources, over the merge that finalized one before', () => {
  const old = session('old', 1, { hasCopy: false, finalized: true });
  const source = session('source', 2, { finalized: true, mergedInto: 'old' });
  const merge = session('merge', 3, { mergeSources: ['source'] });
  assert.deepEqual(sidebarSessions([old, source, merge]).children.get('merge'), [source]);
});

test('releasing a merge restores the source to its normal position even if it kept its copy', () => {
  const source = session('source', 3);
  const older = session('older', 2);
  const merge = session('merge', 1, { mergeSources: [source.id] });
  assert.deepEqual(sidebarSessions([source, merge, older]).byProject.get('p'), [older, source, merge]);
  assert.deepEqual(sidebarSessions([source, merge, older]).roots.get('p'), [older, merge]);
  const released = sidebarSessions([source, older]);
  assert.deepEqual(released.byProject.get('p'), [source, older]);
  assert.equal(released.greyed.size, 0);
});
