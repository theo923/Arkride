import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCAL_COMMANDS, routeCommand } from '../src/shared/commands.ts';
import { toCommands } from '../src/main/omp.ts';

test('a listed command wins over the unavailable ones, by name or alias, up to a space or colon', () => {
  const commands = toCommands([
    { name: 'deploy', source: 'file' },
    { name: 'tree', source: 'skill' },
  ]);
  assert.deepEqual(routeCommand('/quit', commands), { kind: 'arkride', name: 'exit', args: '' });
  assert.deepEqual(routeCommand('/queue: run the tests', commands), { kind: 'arkride', name: 'queue', args: 'run the tests' });
  assert.deepEqual(routeCommand('/settings', commands), { kind: 'terminal', name: 'settings' });
  assert.deepEqual(routeCommand('/tree', commands), { kind: 'omp' });
  assert.equal(routeCommand('/branch', commands).kind, 'unavailable');
  assert.deepEqual(routeCommand('/advisor configure', commands), { kind: 'arkride', name: 'advisor-configure', args: '' });
  assert.deepEqual(routeCommand('/advisor on', commands), { kind: 'omp' });
  assert.deepEqual(routeCommand('what does /new do?', commands), { kind: 'omp' });
});

test("before the project's commands are loaded, Arkride's own decide", () => {
  assert.deepEqual(routeCommand('/new', undefined), { kind: 'arkride', name: 'new', args: '' });
  assert.equal(routeCommand('/tree', undefined).kind, 'unavailable');
  assert.deepEqual(routeCommand('/toString', undefined), { kind: 'omp' });
});

test('Isolated dispatch stays local before discovery and when a project claims the command', () => {
  const commands = toCommands([{ name: 'isolated', source: 'file' }]);
  for (const catalog of [undefined, commands]) {
    assert.deepEqual(routeCommand(' /ISOlated inspect\nfiles', catalog), { kind: 'arkride', name: 'isolated', args: 'inspect\nfiles' });
    assert.deepEqual(routeCommand('/isolated:11111111-1111-4111-8111-111111111111 inspect', catalog), { kind: 'arkride', name: 'isolated', args: 'inspect' });
    assert.deepEqual(routeCommand('/isolated', catalog), { kind: 'arkride', name: 'isolated', args: '' });
    assert.deepEqual(routeCommand('/isolated-other task', catalog), { kind: 'omp' });
  }
});

test("omp's own command of the same name or alias replaces Arkride's", () => {
  const commands = toCommands([
    { name: 'fork', source: 'file' },
    { name: 'leave', aliases: ['quit'], source: 'builtin' },
  ]);
  assert.equal(commands.filter(command => command.name === 'fork').length, 1);
  assert.equal(
    commands.some(command => command.name === 'exit'),
    false,
  );
  assert.equal(commands.length, 2 + toCommands([]).length - 2);
  assert.ok(LOCAL_COMMANDS.every(local => toCommands([]).includes(local)));
});
