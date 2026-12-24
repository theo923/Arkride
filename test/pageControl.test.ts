import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlOn, init, setControl } from '../src/extension/tools.ts';

type Changed = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

test('page control is off unless `true` is stored, and the choice is remembered', async () => {
  const stored: Record<string, unknown> = {};
  let changed!: Changed;
  let cancelled!: (source: { tabId?: number }, reason: string) => void;
  const area = (values: Record<string, unknown>) => ({
    get: async (key: string) => ({ [key]: values[key] }),
    set: async (items: Record<string, unknown>) => void Object.assign(values, items),
  });
  Object.assign(globalThis, {
    addEventListener: () => {},
    chrome: {
      // The session value of earlier versions no longer counts.
      storage: { local: area(stored), session: area({ control: true }), onChanged: { addListener: (listener: Changed) => (changed = listener) } },
      debugger: { onDetach: { addListener: (listener: typeof cancelled) => (cancelled = listener) }, onEvent: { addListener: () => {} } },
    },
  });

  for (const value of [undefined, false, 'true', 1]) {
    stored.control = value;
    await init();
    assert.equal(controlOn(), false, String(value));
  }
  stored.control = true;
  await init();
  assert.equal(controlOn(), true);

  // The other page's switch, through the shared storage.
  changed({ control: { newValue: false } }, 'local');
  assert.equal(controlOn(), false);
  changed({ control: { newValue: true } }, 'session');
  assert.equal(controlOn(), false);
  changed({ control: { newValue: true } }, 'local');
  assert.equal(controlOn(), true);

  setControl(false);
  assert.equal(stored.control, false);
  assert.ok(cancelled);
});
