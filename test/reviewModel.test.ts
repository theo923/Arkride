import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalKey, diffLines, radarPaths, readyForReview, reviewEvidence, reviewPrompt, type Comment } from '../src/renderer/reviewModel.ts';
import type { AgentSnapshot, SessionInfo, WorkspaceReview } from '../src/shared/types.ts';

const info: SessionInfo = {
  id: 'a',
  projectId: 'p',
  title: 'Improve search',
  updatedAt: 10,
  status: 'completed',
  needsInput: false,
  running: false,
  hasCopy: true,
  hasChanges: true,
  finalizing: false,
  mergingFiles: false,
  inBatch: false,
  planner: { model: '', thinking: '' },
  workers: [],
  approval: 'write',
};
const copy: WorkspaceReview = { revision: 'v1', behind: false, files: [], conflicts: [], unresolved: [], overlaps: [] };

test('inbox spans projects without offering work in progress, held sources or finalized results', () => {
  const rows = readyForReview([
    info,
    { ...info, id: 'waiting', needsInput: true },
    { ...info, id: 'running', running: true },
    { ...info, id: 'source' },
    { ...info, id: 'merge', mergeSources: ['source'], hasChanges: false },
    { ...info, id: 'done', finalized: true, hasCopy: false },
    { ...info, id: 'other', projectId: 'q', hasCopy: false, updatedAt: 20 },
  ]);
  assert.deepEqual(
    rows.map(s => s.id),
    ['other', 'a'],
  );
});

test('comments target the correct side after deletions, no-newline markers and hunk jumps', () => {
  const diff = diffLines('diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -9,2 +9,3 @@\n context\n-old\n\\ No newline at end of file\n+new\n+next\n@@ -20 +21 @@ title\n-last\n+end\n');
  assert.deepEqual(
    diff.lines.flatMap(line => (line.anchor ? [line.anchor] : [])),
    [
      { side: 'new', number: 9 },
      { side: 'old', number: 10 },
      { side: 'new', number: 10 },
      { side: 'new', number: 11 },
      { side: 'old', number: 20 },
      { side: 'new', number: 21 },
    ],
  );
  assert.deepEqual(diffLines('Binary files a/img and b/img differ').lines, []);
});

test('feedback sends both sides together and refuses the entire batch after revision drift', () => {
  const first: Comment = { path: 'src/a.ts', side: 'old', number: 6, text: 'Keep the fallback', revision: 'v1' };
  const second: Comment = { ...first, path: 'b.ts', side: 'new', text: 'Check the result' };
  const prompt = reviewPrompt('v1', [first, second]);
  assert.match(prompt, /"src\/a.ts":6 \(old\) — Keep the fallback/);
  assert.match(prompt, /"b.ts":6 \(new\) — Check the result/);
  assert.throws(() => reviewPrompt('v2', [first, { ...second, revision: 'v2' }]), /stale/);
});

test('approval expires with changed files, unresolved work or a new non-isolated turn', () => {
  const signature = approvalKey(info, copy);
  assert.notEqual(signature, approvalKey(info, { ...copy, revision: 'v2' }));
  assert.notEqual(signature, approvalKey(info, { ...copy, conflicts: ['file'] }));
  assert.notEqual(signature, approvalKey({ ...info, openItems: [{ id: '1', version: 'v2', kind: 'blocked', text: 'Waiting for input' }] }, copy));
  assert.notEqual(approvalKey(info), approvalKey({ ...info, updatedAt: 20 }));
});

test('a shared path retains both conflict and overlap reasons', () => {
  const radar = radarPaths({ ...copy, conflicts: ['a'], unresolved: ['b'], overlaps: [{ sessionId: 's', title: 'Tabs', files: ['a', 'c'] }] });
  assert.deepEqual([...radar.get('a')!], ['Project conflict', 'Also edited by Tabs (s)']);
  assert.deepEqual([...radar.get('b')!], ['Unresolved markers']);
  assert.deepEqual([...radar.get('c')!], ['Also edited by Tabs (s)']);
});

test('evidence keeps failed checks and real exit codes, not text claims or removed workers', () => {
  const agent: AgentSnapshot = {
    meta: { id: 'main', kind: 'main', role: '', task: '', model: '', status: 'completed', activity: '', tokens: 0, cost: 0 },
    items: [
      { kind: 'text', text: 'All tests passed.' },
      { kind: 'tool', callId: 'run', name: 'bash', args: { command: 'npm test' }, status: 'error', exitCode: 1, output: 'failure' },
    ],
  };
  const evidence = reviewEvidence({ agents: [agent, { ...agent, meta: { ...agent.meta, id: 'hidden' } }], removed: ['hidden'] });
  assert.deepEqual(
    evidence.map(item => [item.agent, item.check, item.title, item.tool.exitCode, item.tool.output]),
    [['main', true, 'npm test', 1, 'failure']],
  );
});
