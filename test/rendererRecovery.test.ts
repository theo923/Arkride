import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BrowserWindow } from 'electron';
import { watchRenderer } from '../src/main/rendererRecovery.ts';

function fixture() {
  const events = new EventEmitter();
  const loads: PromiseWithResolvers<void>[] = [];
  const questions: PromiseWithResolvers<boolean>[] = [];
  let stopping = false;
  let crashed = false;
  const win = {
    webContents: Object.assign(events, { isCrashed: () => crashed }),
    loadFile(page: string) {
      assert.equal(page, 'local.html');
      const load = Promise.withResolvers<void>();
      loads.push(load);
      return load.promise;
    },
  };
  const reveal = watchRenderer(
    win as unknown as BrowserWindow,
    'local.html',
    () => !stopping,
    () => {
      const question = Promise.withResolvers<boolean>();
      questions.push(question);
      return question.promise;
    },
  );
  return {
    loads,
    questions,
    reveal,
    stop() {
      stopping = true;
    },
    gone(reason: string) {
      crashed = reason !== 'clean-exit';
      events.emit('render-process-gone', {}, { reason });
    },
    shortcut() {
      let prevented = false;
      events.emit('before-input-event', { preventDefault: () => (prevented = true) }, { type: 'keyDown', control: true, shift: true, key: 'R' });
      return prevented;
    },
  };
}

test('revealing a healthy window preserves drafts; only an explicit shortcut reloads it', async () => {
  const f = fixture();
  f.loads[0]!.resolve();
  await f.loads[0]!.promise;
  f.reveal();
  f.gone('clean-exit');
  assert.equal(f.loads.length, 1);
  assert.ok(f.shortcut());
  assert.equal(f.loads.length, 2);
});

test('one automatic reload, then one question even if the interrupted load also rejects', async () => {
  const f = fixture();
  f.gone('killed');
  f.reveal();
  assert.equal(f.loads.length, 2);
  f.gone('oom');
  f.loads[1]!.reject(new Error('interrupted'));
  await assert.rejects(f.loads[1]!.promise);
  assert.equal(f.loads.length, 2);
  assert.equal(f.questions.length, 1);
  f.questions[0]!.resolve(true);
  await f.questions[0]!.promise;
  assert.equal(f.loads.length, 3);
  f.gone('crashed');
  f.stop();
  f.questions[1]!.resolve(true);
  await f.questions[1]!.promise;
  assert.equal(f.loads.length, 3);
});

test('finishing navigation does not reset the automatic retry limit', async () => {
  const f = fixture();
  f.gone('oom');
  f.loads[1]!.resolve();
  await f.loads[1]!.promise;
  f.gone('crashed');
  assert.equal(f.questions.length, 1);
  assert.equal(f.loads.length, 2);
});

test('failed recovery can be declined and retried on reveal, but not during shutdown', async () => {
  const f = fixture();
  f.gone('crashed');
  f.loads[1]!.reject(new Error('cannot load'));
  await assert.rejects(f.loads[1]!.promise);
  f.questions[0]!.resolve(false);
  await f.questions[0]!.promise;
  assert.equal(f.loads.length, 2);
  f.reveal();
  assert.equal(f.loads.length, 3);
  f.stop();
  f.gone('killed');
  f.shortcut();
  assert.equal(f.questions.length, 1);
  assert.equal(f.loads.length, 3);
});
