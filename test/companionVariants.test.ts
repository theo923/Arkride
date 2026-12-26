import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companionScene, companionWorkers, pickVariant, VARIANTS } from '../src/renderer/companionVariants.ts';
import type { CompanionRow, CompanionState } from '../src/shared/companion.ts';

const running: CompanionState = { mood: 'running', activity: 'editing', title: 'Editor', detail: '', workers: 1, others: 0 };
function row(id: string, workers: number): CompanionRow {
  return { id, mood: 'running', title: id, detail: '', workers, workerDetails: [], verify: [], todos: [], suggestions: [] };
}

test('concurrent work does not mask a question, result or idle mood', () => {
  for (const mood of ['waiting', 'completed', 'failed', 'idle'] as const) {
    assert.equal(companionScene({ ...running, mood, workers: 3, others: 2 }), mood);
  }
});

test('only running rows contribute workers and sessions, counting the primary once', () => {
  const state = { ...running, others: 1, sessions: [row('a', 1), row('b', 0)] };
  assert.equal(companionWorkers(state), 1);
  assert.equal(companionScene(state), 'multiSession');
  const split = { ...state, sessions: [row('a', 1), row('b', 1)] };
  assert.equal(companionWorkers(split), 2);
  assert.equal(companionScene(split), 'multiSessionWorkers');
  assert.equal(companionScene({ ...state, sessions: [row('a', 1), { ...row('b', 2), mood: 'completed' }] }), 'editing');
});

test('a summary alone selects the activity or the applicable concurrent scene', () => {
  assert.equal(companionScene(running), 'editing');
  assert.equal(companionScene({ ...running, workers: 2 }), 'multiWorker');
  assert.equal(companionScene({ ...running, others: 1 }), 'multiSession');
  assert.equal(companionScene({ ...running, workers: 2, others: 1 }), 'multiSessionWorkers');
});

const concurrent = ['multiWorker', 'multiSession', 'multiSessionWorkers'];

test('each concurrent scene has 18 synchronized team routines plus the original pair', () => {
  const names = Object.values(VARIANTS)
    .flat()
    .map(variant => variant.name);
  const movements = new Set<string>();
  for (const scene of concurrent) {
    const variants = VARIANTS[scene]!;
    assert.equal(variants.length, 20, scene);
    for (const [i, { name, tracks }] of variants.entries()) {
      assert.equal(names.indexOf(name), names.lastIndexOf(name), name);
      const movement = JSON.stringify(tracks);
      assert.ok(!movements.has(movement), name);
      movements.add(movement);
      if (i >= 18) continue;
      for (const part of ['body', 'gaze', 'handL', 'handR', 'mateL', 'mateR']) {
        assert.equal(tracks[part]?.length, tracks.body!.length, `${name}: ${part} timing`);
        assert.ok(new Set(tracks[part]).size > 1, `${name}: ${part} must move`);
      }
    }
  }
});

test('each concurrent scene rotates without immediately repeating any movement', () => {
  for (const scene of concurrent) {
    const variants = VARIANTS[scene]!;
    for (const { name } of variants) {
      const next = pickVariant(scene, name, false);
      assert.ok(variants.includes(next));
      assert.notEqual(next.name, name);
    }
  }
});
