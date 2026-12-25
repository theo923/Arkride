import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseWork, closeWork, finishWork, pinWork, requireReview, trackWork } from '../src/main/openItems.ts';
import type { SessionRecord } from '../src/main/session.ts';

type Work = Pick<SessionRecord, 'id' | 'openItems' | 'pendingWork'>;

test('a restart keeps unfinished tasks, not completed steps or duplicate checklist events', () => {
  const work: Work = { id: 'one' };
  const phases = [{ name: 'Export', tasks: [{ content: 'Review CSV', status: 'pending' as const }] }];
  trackWork(work, phases);
  trackWork(work, phases);
  const restart: Work = JSON.parse(JSON.stringify(work));
  finishWork(restart, []);
  assert.deepEqual(
    restart.openItems?.map(item => item.text),
    ['Review CSV'],
  );
  assert.equal(restart.pendingWork, undefined);
  trackWork(restart, phases);
  finishWork(restart, [], 'No progress.');
  assert.deepEqual(
    restart.openItems?.map(item => item.text),
    ['Review CSV'],
  );
  const clean: Work = { id: 'two' };
  trackWork(clean, phases);
  trackWork(clean, [{ name: 'Export', tasks: [{ content: 'Review CSV', status: 'completed' }] }]);
  finishWork(clean, [], 'Done.');
  assert.equal(clean.openItems, undefined);
});

test('an open checklist item reported in the reply is pinned once, even after unrelated messages', () => {
  const work: Work = { id: 'one', pendingWork: ['Check database'] };
  finishWork(work, [], '```arkride-open-items\nblocked db Check database\n```');
  finishWork(work, [], '```arkride-suggestions\n- Improve the dashboard\n```');
  assert.deepEqual(
    work.openItems?.map(({ id, kind }) => [id, kind]),
    [['db', 'blocked']],
  );
});

test('a manual draft is never silently clipped or submitted empty', () => {
  const work: Work = { id: 'one' };
  const source = 'text:reply';
  for (const text of ['  ', 'x'.repeat(501)]) assert.throws(() => chooseWork(work, { source, text }, 'now'), /1 to 500/);
  assert.equal(work.openItems, undefined);
  const text = 'x'.repeat(500);
  assert.equal(chooseWork(work, { source, text }, 'todo').text, text);
});

test('saved to-dos survive restart without warning, and leave the list once taken up', () => {
  const work: Work = { id: 'one' };
  const task = { source: 'text:reply', text: '  Check the\n  CSV export ' };
  const saved = chooseWork(work, task, 'todo');
  assert.equal(saved.text, 'Check the CSV export');
  assert.equal(saved.source, task.source);
  assert.throws(() => chooseWork(work, task, 'now'), /already on the list/);
  const restart: Work = JSON.parse(JSON.stringify(work));
  requireReview([restart], []);
  for (const action of ['now', 'draft'] as const) {
    const taken: Work = JSON.parse(JSON.stringify(restart));
    assert.equal(chooseWork(taken, saved.version, action).id, saved.id);
    assert.equal(taken.openItems, undefined);
    assert.throws(() => chooseWork(taken, saved.version, 'todo'), /changed/);
    finishWork(taken, [], `\`\`\`arkride-open-items\nunfinished ${saved.id} Check the CSV export\n\`\`\``);
    assert.throws(() => requireReview([taken], []), /needs review/);
  }
  // A new draft done at once is never listed.
  chooseWork(restart, { ...task, text: 'Check mobile' }, 'now');
  assert.deepEqual(
    restart.openItems?.map(item => item.id),
    [saved.id],
  );
});

test('only the chosen draft is deferred, and a changed blocker needs a fresh decision', () => {
  const work: Work = { id: 'one' };
  const task = { id: 'db', kind: 'blocked' as const, text: 'Database offline' };
  pinWork(work, task);
  const fork = { ...work, id: 'two' };
  const saved = chooseWork(work, work.openItems![0]!.version, 'todo');
  pinWork(work, task);
  requireReview([work], []);
  assert.throws(() => requireReview([work, fork], []), /needs review/);
  pinWork(work, { ...task, id: 'mobile', text: 'Check mobile' });
  const reviewed = [`one/${work.openItems!.at(-1)!.version}`];
  assert.throws(() => requireReview([work], []), /needs review/);
  requireReview([work], reviewed);
  pinWork(work, { ...task, text: 'Database permissions missing' });
  assert.throws(() => requireReview([work], reviewed), /needs review/);
  assert.throws(() => chooseWork(work, saved.version, 'todo'), /changed/);
});

test('a merge approval cannot cover a fork, another source, a new blocker or changed work on retry', () => {
  const work: Work = { id: 'one' };
  const db = { id: 'db', kind: 'blocked' as const, text: 'Need credentials' };
  pinWork(work, db);
  const reviewed = [`one/${work.openItems![0]!.version}`];
  assert.throws(() => requireReview([work], []), /needs review/);
  const fork = { ...work, id: 'two' };
  assert.throws(() => requireReview([work, fork], reviewed), /needs review/);
  closeWork(fork, db.id);
  requireReview([work, fork], reviewed);
  pinWork(work, { ...db, id: 'conflict', text: 'Check the conflict fix' });
  assert.throws(() => requireReview([work], reviewed), /needs review/);
  closeWork(work, 'conflict');
  pinWork(work, { ...db, kind: 'unverified' });
  assert.throws(() => requireReview([work], reviewed), /needs review/);
  closeWork(work, db.id);
  assert.equal(work.openItems, undefined);
  pinWork(work, db);
  assert.throws(() => requireReview([work], reviewed), /needs review/);
});
