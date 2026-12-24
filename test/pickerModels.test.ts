import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickerModels } from '../src/main/omp.ts';

test('release dates outrank names and revisions, and a provider date wins over the maker’s', () => {
  const model = (id: string, revision: string) => ({ id, provider: 'openai-codex', identity: { class: 'openai', family: 'gpt', revision } });
  const sorted = pickerModels([model('a', '6.0'), model('b', '5.5'), model('c', '6.1'), model('d', '4.0')], {
    'openai/a': '2026-03-12',
    'openai/b': '2026-01-01',
    'openai-codex/b': '2026-11-01',
    'openai/c': '2026-09',
  });
  assert.deepEqual(
    sorted.map(m => m.name),
    ['b', 'c', 'a', 'd'],
  );
  assert.equal(sorted[0]!.date, '2026-11-01');
  assert.equal(sorted[3]!.date, undefined);
});

test('a revision ahead of the snapshot stays visible, without attributing another family’s release to it', () => {
  const model = (revision: string, family = 'pro') => ({ id: `${family}-${revision}`, provider: 'p', identity: { class: 'maker', family, revision } });
  const sorted = pickerModels([model('5.9'), model('5.10'), model('5.8'), model('9.0', 'other')], { 'p/pro-5.9': '2026-04-10' });
  assert.deepEqual(
    sorted.map(m => m.name),
    ['pro-5.10', 'pro-5.9', 'other-9.0', 'pro-5.8'],
  );
  assert.equal(sorted[0]!.date, undefined);
  assert.deepEqual(
    pickerModels([model('5.9'), model('5.10')], {}).map(m => m.name),
    ['pro-5.10', 'pro-5.9'],
  );
});

test('provider prefixes do not swallow dotted model versions or match unrelated providers', () => {
  const model = { id: 'openai.gpt-5.6', provider: 'bedrock-mantle', identity: { class: 'openai' } };
  const [match, unknown] = pickerModels([model, { id: 'gpt-5.6', provider: 'private' }], { 'openai/gpt-5.6': '2026-08-12' });
  assert.equal(match!.date, '2026-08-12');
  assert.equal(unknown!.date, undefined);
});

test('omp base rates retain fractional and one-sided zero prices, but unknown or invalid rates are not advertised as free', () => {
  const model = { id: 'tiny', provider: 'local', reasoning: true, thinking: { efforts: ['low'] } };
  const cost = { input: 0, output: 0.0025, cacheRead: 0.001 };
  const [priced] = pickerModels([{ ...model, cost }], {});
  assert.deepEqual(priced!.cost, { input: 0, output: 0.0025 });
  assert.equal(priced!.id, 'local/tiny');
  assert.deepEqual(priced!.thinking, ['low']);
  for (const cost of [undefined, { input: 0, output: 0 }, { input: -1, output: 1 }, { input: 1, output: NaN }]) {
    assert.equal(pickerModels([{ ...model, cost }], {})[0]!.cost, undefined);
  }
});
