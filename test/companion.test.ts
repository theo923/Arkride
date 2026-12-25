import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampCompanion, type CompanionSession, companionState } from '../src/shared/companion.ts';
import type { AgentMeta, Item, Status } from '../src/shared/types.ts';

function agent(id: string, status: Status, items: Item[] = [], meta: Partial<AgentMeta> = {}) {
  return { meta: { id, kind: id === 'main' ? 'main' : 'omp', role: '', task: '', model: '', status, activity: '', tokens: 0, cost: 0, ...meta } satisfies AgentMeta, items };
}

function session(id: string, change: Partial<CompanionSession> = {}): CompanionSession {
  return { id, title: id, updatedAt: 1, needsInput: false, busy: false, agents: [agent('main', 'idle')], ...change };
}

const tool = (name: string, intent?: string): Item => ({ kind: 'tool', callId: name, name, args: { command: 'secret' }, status: 'running', output: 'secret', ...(intent && { intent }) });
const running = (items: Item[], meta?: Partial<AgentMeta>) => session('a', { busy: true, agents: [agent('main', 'running', items, meta)] });
const finished = (id: string, status: Status, endedAt: number, updatedAt = endedAt) => session(id, { updatedAt, agents: [agent('main', status, [], { endedAt })] });

test('a question beats work, which beats a finished run; the latest of a kind wins', () => {
  const done = finished('done', 'completed', 50, 9);
  const older = session('older', { busy: true, updatedAt: 2 });
  const newer = session('newer', { busy: true, updatedAt: 3 });
  const asking = session('asking', { needsInput: true, busy: true, updatedAt: 1 });
  assert.equal(companionState([done], 0).sessionId, 'done');
  const atWork = companionState([done, newer, older], 0);
  assert.equal(atWork.sessionId, 'newer');
  assert.equal(atWork.state.others, 1);
  const waiting = companionState([done, newer, asking, older], 0);
  assert.equal(waiting.sessionId, 'asking');
  assert.equal(waiting.state.mood, 'waiting');
  assert.equal(waiting.state.others, 2);
});

test('the running tool call says the activity, and its intent the detail', () => {
  for (const [name, activity] of [
    ['read', 'reading'],
    ['grep', 'searching'],
    ['web_search', 'searching'],
    ['edit', 'editing'],
    ['bash', 'command'],
    ['browser_tab', 'browsing'],
  ] as const) {
    const { state } = companionState([running([tool(name, 'Doing it')], { activity: name })], 0);
    assert.deepEqual([state.activity, state.detail], [activity, 'Doing it'], name);
  }
  const { state } = companionState([running([tool('bash')], { activity: 'bash', progressPercent: 40 })], 0);
  assert.equal(state.detail, 'Running a command');
  assert.equal(state.progress, 40);
  assert.equal(companionState([running([{ kind: 'text', text: 'Hi', live: true }])], 0).state.activity, 'writing');
  assert.equal(companionState([running([{ ...(tool('read') as Extract<Item, { kind: 'tool' }>), status: 'done' }])], 0).state.activity, 'thinking');
});

test('workers: delegating while the orchestrator waits on them, else what a running one does', () => {
  const delegating = session('a', { busy: true, agents: [agent('main', 'running', [tool('wait')]), agent('w', 'running', [tool('edit')])] });
  assert.equal(companionState([delegating], 0).state.activity, 'delegating');
  assert.equal(companionState([delegating], 0).state.workers, 1);
  const idle = session('a', { busy: true, agents: [agent('main', 'waiting'), agent('w', 'running', [tool('edit')])] });
  assert.equal(companionState([idle], 0).state.activity, 'editing');
  assert.equal(companionState([running([tool('wait')])], 0).state.activity, 'thinking');
});

test('a finished run shows until seen; one the user stopped does not show', () => {
  assert.equal(companionState([finished('a', 'failed', 10)], 5).state.mood, 'failed');
  assert.equal(companionState([finished('a', 'completed', 10)], 5).state.mood, 'completed');
  assert.deepEqual(companionState([finished('a', 'completed', 10)], 10), { state: { mood: 'idle', title: '', detail: '', workers: 0, others: 0 } });
  assert.equal(companionState([finished('a', 'aborted', 10)], 5).state.mood, 'idle');
});

test('the window is kept inside the display', () => {
  const area = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(clampCompanion({ x: 500, y: -30 }, area), { x: -260, y: 0 });
  assert.deepEqual(clampCompanion({ x: -3000, y: 2000 }, area), { x: -1920, y: 780 });
});
