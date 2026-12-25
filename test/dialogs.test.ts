import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { type MessageBox, resendDialogs, resolveDialog, showDialog } from '../src/main/dialogs.ts';
import type { DialogRequest, Push } from '../src/shared/types.ts';

function fakeWindow({ visible = true, destroyed = false } = {}) {
  const sent: Push[] = [];
  const win = { isDestroyed: () => destroyed, isVisible: () => visible, webContents: { send: (_channel: string, message: Push) => sent.push(message) } };
  return { win: win as unknown as BrowserWindow, sent };
}

const ask = (id: string): DialogRequest => ({ id, message: `${id}?`, buttons: ['Yes', 'No'], primary: 1, cancelId: 1 });

const unused: MessageBox = () => assert.fail('asked the system');

test('a visible window is asked, and its answer resolves the question', async () => {
  const { win, sent } = fakeWindow();
  const answer = showDialog(win, ask('visible'), unused);
  assert.deepEqual(sent, [{ type: 'dialog', dialog: ask('visible') }]);
  resolveDialog('visible', 1);
  assert.equal(await answer, 1);
});

test('without a window to see, the system asks', async () => {
  const hidden = fakeWindow({ visible: false });
  const destroyed = fakeWindow({ destroyed: true });
  const asked: [BrowserWindow | undefined, MessageBoxOptions][] = [];
  const native: MessageBox = async (win, options) => {
    asked.push([win, options]);
    return { response: 1 };
  };
  for (const win of [hidden.win, destroyed.win, null]) assert.equal(await showDialog(win, ask('native'), native), 1);
  assert.deepEqual(
    asked.map(([win]) => win),
    [hidden.win, undefined, undefined],
  );
  const { buttons, defaultId, cancelId, message } = asked[0]![1];
  assert.deepEqual({ buttons, defaultId, cancelId, message }, { buttons: ['Yes', 'No'], defaultId: 1, cancelId: 1, message: 'native?' });
  assert.deepEqual([...hidden.sent, ...destroyed.sent], []);
});

test('a page that loads is sent what is still unanswered, and each answer goes to its own question', async () => {
  const first = fakeWindow();
  const one = showDialog(first.win, ask('one'), unused);
  const two = showDialog(first.win, ask('two'), unused);
  resolveDialog('two', 0);
  assert.equal(await two, 0);

  const reloaded = fakeWindow();
  resendDialogs(reloaded.win);
  assert.deepEqual(reloaded.sent, [{ type: 'dialog', dialog: ask('one') }]);
  resolveDialog('one', 1);
  assert.equal(await one, 1);

  const later = fakeWindow();
  resendDialogs(later.win);
  assert.deepEqual(later.sent, []);
});
