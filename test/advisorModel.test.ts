import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelOf } from '../src/renderer/advisorModel.ts';

const sonnet = { id: 'anthropic/sonnet', name: 'Sonnet', provider: 'anthropic', thinking: ['low', 'high'] };
const local = { id: 'ollama/llama3:8b', name: 'Llama', provider: 'ollama', thinking: [] };
const models = [sonnet, local];

test('a saved model is found, with and without its level', () => {
  assert.deepEqual(modelOf('anthropic/sonnet', models), { model: sonnet, id: 'anthropic/sonnet', level: '' });
  assert.deepEqual(modelOf('anthropic/sonnet:high', models), { model: sonnet, id: 'anthropic/sonnet', level: 'high' });
});

test("a colon of the id's own is not a level", () => {
  assert.deepEqual(modelOf('ollama/llama3:8b', models), { model: local, id: 'ollama/llama3:8b', level: '' });
});

test('an unlisted model is kept whole', () => {
  assert.deepEqual(modelOf('openai/gone:high', models), { model: undefined, id: 'openai/gone:high', level: '' });
});
