import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelInfo, SessionSnapshot } from '../src/shared/types.ts';
import { arenaRuns, meanScore, parsePreset, rankModels, resultOf, teamRun, type Arena, type Preset } from '../src/renderer/teams.ts';
import { readMemory, saveMemory, withMemory } from '../src/renderer/projectMemory.ts';

const models: ModelInfo[] = [
  { id: 'p/fast', provider: 'p', name: 'Fast', thinking: [], cost: { input: 1, output: 1 } },
  { id: 'p/deep', provider: 'p', name: 'Deep', thinking: ['high'], cost: { input: 2, output: 4 } },
];
const preset: Preset = {
  version: 1,
  name: 'Implement',
  planner: { model: 'p/deep', thinking: 'high', instructions: 'Plan first.' },
  workers: [{ model: 'p/fast', thinking: '', instructions: 'Run focused checks.' }],
};

test('team exchange cannot set approvals, override isolation or dispatch an unsupported role', () => {
  for (const fields of [
    { approval: 'yolo' },
    { isolated: false },
    { planner: { ...preset.planner, approval: 'yolo' } },
    { workers: [preset.workers[0], preset.workers[0]] },
    { version: 2 },
    { name: ' ' },
    { workers: [{}] },
  ]) {
    assert.throws(() => parsePreset(JSON.stringify({ ...preset, ...fields })));
  }
  const loaded = parsePreset(JSON.stringify(preset));
  assert.throws(() => teamRun(loaded, 'Fix', models.slice(0, 1)), /available/);
  assert.throws(() => teamRun({ ...loaded, planner: { ...loaded.planner, thinking: 'impossible' } }, 'Fix', models), /available/);
  const run = teamRun(loaded, 'Fix', models);
  assert.deepEqual(run.assignment, { planner: { model: 'p/deep', thinking: 'high' }, workers: [{ model: 'p/fast', thinking: '' }], approval: 'always-ask', isolated: true, workersOff: false });
  assert.match(run.prompt, /^Fix[\s\S]*Plan first[\s\S]*p\/fast[\s\S]*Run focused checks/);
});

test('memory stays with its project, can be cleared and leaves slash commands alone', () => {
  const map = new Map<string, string>();
  const storage = { setItem: (key: string, value: string) => map.set(key, value), getItem: (key: string) => map.get(key) ?? null, removeItem: (key: string) => map.delete(key) };
  saveMemory('a', { notes: 'Use native widgets.', source: 'UI guide' }, storage);
  assert.equal(readMemory('a', storage).source, 'UI guide');
  const prompt = withMemory('a', 'Design', storage);
  assert.match(prompt, /^Design[\s\S]*UI guide\nUse native widgets\.$/);
  assert.equal(withMemory('a', prompt, storage), prompt);
  assert.equal(withMemory('a', ' /skill:review', storage), ' /skill:review');
  assert.equal(withMemory('b', 'Design', storage), 'Design');
  saveMemory('a', { notes: ' ', source: 'UI guide' }, storage);
  assert.equal(withMemory('a', 'Design', storage), 'Design');
});

test('arena holds prompt, worker policy and isolation constant across distinct planners', () => {
  const runs = arenaRuns('p/fast', 'p/deep', 'Compare', models);
  assert.deepEqual(
    runs.map(r => r.assignment.planner.model),
    ['p/fast', 'p/deep'],
  );
  for (const { assignment, prompt } of runs) {
    assert.equal(prompt, 'Compare');
    assert.equal(assignment.isolated, true);
    assert.equal(assignment.workersOff, true);
    assert.equal(assignment.approval, 'always-ask');
  }
  assert.throws(() => arenaRuns('p/fast', 'p/fast', 'Compare', models));
  assert.throws(() => arenaRuns('p/fast', 'p/gone', 'Compare', models));
});

test('routing weighs prompt complexity, catalog pricing and only completed, revealed local ratings', () => {
  const history: Arena = {
    id: 'a',
    title: 'Fix',
    revealed: false,
    entries: [
      { id: '1', model: 'p/fast', scores: [1, 1, 1] },
      { id: '2', model: 'p/deep', scores: [5, 5, 5] },
    ],
  };
  assert.equal(meanScore([4, 5, 0]), undefined);
  assert.equal(meanScore([4, 5, 3]), 4);
  assert.equal(rankModels(models, 'Debug a race', [])[0]!.model.id, 'p/deep');
  assert.equal(rankModels(models, 'Rename', [history])[0]!.model.id, 'p/fast');
  assert.equal(rankModels(models, 'Rename', [{ ...history, revealed: true }])[0]!.model.id, 'p/deep');
  assert.equal(rankModels(models, 'Rename', [])[1]!.price, 2.4);
});

test('arena reports the latest turn, strips internal blocks and accounts for every agent', () => {
  const snapshot = {
    agents: [
      {
        meta: { model: 'p/fast', cost: 1, startedAt: 100, endedAt: 300 },
        items: [
          { kind: 'text', text: 'old' },
          { kind: 'user', text: 'new' },
          { kind: 'text', text: 'Done\n```arkride-title\nHidden\n```' },
        ],
      },
      { meta: { cost: 2 } },
    ],
  } as SessionSnapshot;
  assert.deepEqual(resultOf(snapshot), { answer: 'Done', cost: 3, start: 100, end: 300, actual: 'p/fast' });
  snapshot.agents[0]!.items.pop();
  assert.equal(resultOf(snapshot).answer, '');
});
