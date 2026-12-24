import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { adoptDataFolder, adoptStoreFile, dropWebuiModels } from '../src/main/migrate.ts';

test('what Kulo saved moves to the Arkride names and never replaces newer data', async t => {
  const appData = await mkdtemp(join(tmpdir(), 'arkride-migrate-'));
  t.after(() => rm(appData, { recursive: true, force: true }));
  const folder = join(appData, 'Arkride');
  assert.equal(adoptDataFolder(appData), folder);

  await mkdir(join(appData, 'Kulo'));
  await writeFile(join(appData, 'Kulo', 'kulo.json'), 'old');
  assert.equal(adoptDataFolder(appData), folder);
  assert.equal(await readFile(adoptStoreFile(folder), 'utf8'), 'old');

  // A Kulo run again after the move leaves its own data behind.
  await mkdir(join(appData, 'Kulo'));
  await writeFile(join(folder, 'kulo.json'), 'stale');
  assert.equal(adoptDataFolder(appData), folder);
  assert.equal(await readFile(adoptStoreFile(folder), 'utf8'), 'old');
});

test('Open WebUI models are dropped from saved workers and planner', () => {
  const kept = { model: 'anthropic/claude', thinking: 'high' };
  const webui = { model: 'open-webui/qwen3:8b', thinking: '' };
  assert.deepEqual(dropWebuiModels({ planner: webui, workers: [webui, kept] }), { planner: { model: '', thinking: '' }, workers: [kept] });
  assert.deepEqual(dropWebuiModels({ planner: kept, workers: [webui] }), { planner: kept, workers: [] });
});
