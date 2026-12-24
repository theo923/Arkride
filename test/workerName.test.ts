import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workerName, workerPath } from '../src/renderer/workerName.ts';

test('an area and role id reads as "Area - Role", with omp\'s number after it', () => {
  assert.equal(workerName('PickerEngineer'), 'Picker - Engineer');
  assert.equal(workerName('IconDesigner'), 'Icon - Designer');
  assert.equal(workerName('PickerEngineer2'), 'Picker - Engineer 2');
  assert.equal(workerName('PickerEngineer-2'), 'Picker - Engineer 2');
});

test('the area is split between words and keeps acronyms whole', () => {
  assert.equal(workerName('WebUIPickerEngineer'), 'Web UI Picker - Engineer');
  assert.equal(workerName('MCPEngineer'), 'MCP - Engineer');
});

test('a nested id shows its last part, and its parents where told in full', () => {
  assert.equal(workerName('AppEngineer.IconDesigner'), 'Icon - Designer');
  assert.equal(workerPath('AppEngineer.IconDesigner'), 'App - Engineer / Icon - Designer');
});

test('other ids are left as they are', () => {
  for (const id of ['Engineer', 'Designer', 'Unraid-1', 'CommandBackend', 'Engineering']) assert.equal(workerName(id), id);
});
