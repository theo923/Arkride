import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebuiCatalog, WebuiSettings } from '../src/shared/types.ts';
import { withModel } from '../src/shared/webuiModel.ts';

const webui: WebuiSettings = { url: 'http://server', model: 'a', toolIds: ['mine'], knowledgeIds: ['docs'], webSearch: false, approval: 'ask' };
const catalog: WebuiCatalog = { models: [{ id: 'b', name: 'B', toolIds: ['mine', 'theirs'], knowledge: [] }], tools: [], knowledge: [] };

test('picking a model ticks its tools on top of the ticked ones, each once', () => {
  assert.deepEqual(withModel(webui, 'b', catalog), { ...webui, model: 'b', toolIds: ['mine', 'theirs'] });
});

test('picking none keeps the ticked tools, with or without the server list', () => {
  assert.deepEqual(withModel(webui, '', catalog), { ...webui, model: '' });
  assert.deepEqual(withModel(webui, '', null), { ...webui, model: '' });
});
