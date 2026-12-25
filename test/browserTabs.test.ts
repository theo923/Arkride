import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchTabs } from '../src/extension/tabs.ts';

test('the tab list follows the browser, leaves out pages agents cannot use and keeps the newest answer', async () => {
  const events: (() => void)[] = [];
  const event = { addListener: (listener: () => void) => void events.push(listener), removeListener() {} };
  const page = (id: number, url: string, title = `Tab ${id}`) => ({ id, windowId: 1, active: false, url, title });
  /** Answers to the list of all tabs, given when the test decides. */
  const asked: PromiseWithResolvers<object[]>[] = [];
  Object.assign(globalThis, {
    chrome: {
      windows: { onFocusChanged: event },
      tabs: {
        query: ({ active }: { active?: boolean }) => {
          if (active) return Promise.resolve([page(current, '')]);
          asked.push(Promise.withResolvers());
          return asked.at(-1)!.promise;
        },
        onActivated: event,
        onCreated: event,
        onRemoved: event,
        onUpdated: event,
      },
    },
  });

  let current = 2;
  const browser = watchTabs();
  let changes = 0;
  let changed = Promise.withResolvers<void>();
  browser.subscribe(() => {
    changes++;
    changed.resolve();
  });
  const tabs = [page(1, 'chrome://settings/'), page(2, 'https://example.com/', ''), page(3, 'https://example.com/3')];
  asked[0]!.resolve(tabs);
  await changed.promise;
  assert.deepEqual(browser.tabs(), [
    { id: 2, title: 'https://example.com/', url: 'https://example.com/', current: true },
    { id: 3, title: 'Tab 3', url: 'https://example.com/3', current: false },
  ]);

  // An update that changes nothing, then two whose answers come in the wrong order.
  for (let n = 0; n < 3; n++) events[0]!();
  changed = Promise.withResolvers();
  asked[3]!.resolve([page(3, 'https://example.com/new')]);
  await changed.promise;
  asked[2]!.resolve(tabs);
  asked[1]!.resolve(tabs);
  await new Promise(setImmediate);
  assert.deepEqual(
    browser.tabs().map(tab => tab.url),
    ['https://example.com/new'],
  );
  const same = browser.tabs();
  events[0]!();
  asked[4]!.resolve([page(3, 'https://example.com/new')]);
  await new Promise(setImmediate);
  assert.equal(browser.tabs(), same);
  assert.equal(changes, 2);
  current = 4;
  changed = Promise.withResolvers();
  events[4]!();
  asked[5]!.resolve([...tabs, { ...page(4, 'https://example.org/'), windowId: 2 }]);
  await changed.promise;
  assert.deepEqual(
    browser
      .tabs()
      .filter(tab => tab.current)
      .map(tab => tab.id),
    [4],
  );
});
