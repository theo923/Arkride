import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readAdvisorFile, saveAdvisorFile, watchdogFile } from '../src/main/advisor.ts';
import type { AdvisorEntry } from '../src/shared/types.ts';

async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'arkride-advisor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const fresh: AdvisorEntry = {
  name: 'New',
  enabled: true,
  model: '',
  tools: null,
  reviewMode: 'turn',
  reviewInterval: 1,
  syncBacklog: '',
  scope: 'all',
  includeReasoning: true,
  maxNotesPerUpdate: null,
  instructions: '',
};

const FILE = `# Who reviews
instructions: Be brief # shared
custom: kept
advisors:
  # the first one
  - name: Security
    model: anthropic/claude # pinned
    syncBacklog: 3
    mystery: 1
  - name: Broken
    reviewInterval: often
  - name: Docs
    enabled: false
`;

test('saving keeps comments, unknown fields and skipped entries through a rename and a removal', async t => {
  const path = join(await scratch(t), 'WATCHDOG.yml');
  await writeFile(path, FILE);
  const file = readAdvisorFile('project', path);
  assert.deepEqual(
    file.advisors.map(({ was, syncBacklog, enabled }) => [was, syncBacklog, enabled]),
    [
      ['Security', '3', true],
      ['Docs', '', false],
    ],
  );
  assert.equal(file.problems.length, 1);
  assert.match(file.problems[0]!, /Broken/);

  saveAdvisorFile(path, file);
  assert.equal(await readFile(path, 'utf8'), FILE);

  const saved = saveAdvisorFile(path, { ...file, advisors: [{ ...file.advisors[0]!, name: 'Safety', reviewInterval: 2 }, fresh] });
  const text = await readFile(path, 'utf8');
  for (const kept of ['# Who reviews', '# shared', 'custom: kept', '# the first one', '# pinned', 'mystery: 1', 'reviewInterval: often']) {
    assert.ok(text.includes(kept), kept);
  }
  assert.ok(!text.includes('Docs'));
  // Defaults of a new advisor are left to omp.
  assert.ok(text.includes('- name: New\n'));
  assert.ok(!text.includes('includeReasoning'));
  assert.deepEqual(
    saved.advisors.map(({ name, reviewInterval }) => [name, reviewInterval]),
    [
      ['Safety', 2],
      ['New', 1],
    ],
  );
});

test('a file that cannot be read is reported and never overwritten', async t => {
  const folder = await scratch(t);
  const path = join(folder, 'WATCHDOG.yml');
  for (const text of ['advisors: [\n', '- a list\n', 'advisors: nobody\n']) {
    await writeFile(path, text);
    assert.equal(readAdvisorFile('user', path).readable, false, text);
    assert.throws(() => saveAdvisorFile(path, { scope: 'user', instructions: '', advisors: [fresh] }), /could not be read/);
    assert.equal(await readFile(path, 'utf8'), text);
  }
});

test('an existing .yaml is edited in place, and a missing file is created as .yml', async t => {
  const folder = await scratch(t);
  assert.equal(watchdogFile(folder), join(folder, 'WATCHDOG.yml'));
  assert.equal(readAdvisorFile('project', watchdogFile(folder)).exists, false);
  await writeFile(join(folder, 'WATCHDOG.yaml'), '');
  assert.equal(watchdogFile(folder), join(folder, 'WATCHDOG.yaml'));
  const saved = saveAdvisorFile(watchdogFile(folder), { scope: 'project', instructions: 'Look closely', advisors: [{ ...fresh, tools: [] }] });
  assert.deepEqual([saved.instructions, saved.advisors[0]!.tools], ['Look closely', []]);
});

test('names have to be distinct and the numbers in range', async t => {
  const path = join(await scratch(t), 'WATCHDOG.yml');
  const save =
    (...advisors: AdvisorEntry[]) =>
    () =>
      saveAdvisorFile(path, { scope: 'project', instructions: '', advisors });
  assert.throws(save({ ...fresh, name: ' ' }), /needs a name/);
  assert.throws(save({ ...fresh, name: 'Code Review' }, { ...fresh, name: 'code-review' }), /Two advisors/);
  assert.throws(save({ ...fresh, reviewInterval: 0 }), /interval/);
  assert.throws(save({ ...fresh, maxNotesPerUpdate: 33 }), /1 to 32/);
  assert.equal(readAdvisorFile('project', path).exists, false);
});
