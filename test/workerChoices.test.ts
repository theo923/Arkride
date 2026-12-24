import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelInfo, Quota, QuotaAccount, QuotaWindow } from '../src/shared/types.ts';
import { firstReset, STALE_MS, workerChoices } from '../src/shared/workerChoices.ts';

const ids = ['anthropic/a', 'openai-codex/b', 'openai-codex/c'];
const workers = ids.map(model => ({ model, thinking: '' }));
const models: ModelInfo[] = ids.map(id => ({ id, name: id, provider: id.split('/')[0]!, thinking: [] }));

const window = (change: Partial<QuotaWindow> = {}): QuotaWindow => ({ id: '5h', label: '5h', left: 0, shared: true, ...change });
const account = (change: Partial<QuotaAccount> = {}): QuotaAccount => ({ id: 'x', provider: 'openai-codex', windows: [window()], fetchedAt: Date.now(), ...change });
const choices = (quota?: Quota, current = 'anthropic/a') => workerChoices(workers, current, models, quota).map(choice => choice.model);

const all = ['openai-codex/b', 'openai-codex/c'];

test('offers only other worker models that omp lists', () => {
  assert.deepEqual(choices(), all);
  assert.deepEqual(choices(undefined, 'openai-codex/b'), ['anthropic/a', 'openai-codex/c']);
  assert.deepEqual(workerChoices(workers, 'anthropic/a', models.slice(0, 2)), [workers[1]]);
  assert.deepEqual(workerChoices([], 'anthropic/a', models), []);
  assert.deepEqual(workerChoices(workers, 'anthropic/a', []), []);
});

test('drops a provider only when every one of its accounts is out', () => {
  assert.deepEqual(choices({ accounts: [account()] }), []);
  assert.deepEqual(choices({ accounts: [account(), account({ id: 'y' })] }), []);
  const spare = account({ id: 'y', windows: [window({ left: 0.5 })] });
  assert.deepEqual(choices({ accounts: [account(), spare] }), all);
  assert.deepEqual(choices({ accounts: [spare, account()] }), all);
});

test('ignores the figures of accounts that are turned off, and a provider with all of them off is out', () => {
  const spent = account({ key: 'account:spent' });
  const spare = account({ id: 'y', key: 'account:spare', windows: [window({ left: 0.5 })] });
  const off = (keys: string[]) => workerChoices(workers, 'anthropic/a', models, { accounts: [spent, spare] }, { 'openai-codex': keys }).map(choice => choice.model);
  assert.deepEqual(off(['account:spent']), all);
  assert.deepEqual(off(['account:spare']), []);
  assert.deepEqual(off(['account:spent', 'account:spare']), []);
});

test('goes on with whichever model has usage first, once the refused one is out', () => {
  const now = Date.now();
  const hour = 3_600_000;
  const spent = (provider: string, ...resets: (number | undefined)[]) => account({ provider, windows: resets.map(resetsAt => window({ resetsAt })) });
  const first = (accounts: QuotaAccount[], refused = new Map<string, number>(), disabled?: Record<string, string[]>) => {
    const next = firstReset(workers, refused, { accounts }, disabled, now);
    return next && [next.choice.model, next.at - now];
  };
  const codex = spent('openai-codex', now + hour);

  assert.deepEqual(first([spent('anthropic', now + 2 * hour), codex]), ['openai-codex/b', hour]);
  assert.deepEqual(first([spent('anthropic', now + hour), spent('openai-codex', now + 2 * hour)]), ['anthropic/a', hour]);
  // An account waits for the last of its spent windows, a provider for the first of its accounts.
  assert.deepEqual(first([spent('anthropic', now + hour, now + 5 * hour), codex, spent('openai-codex', now + 3 * hour)]), ['openai-codex/b', hour]);
  // A window that names no time leaves the choice to the others, or to nothing.
  assert.deepEqual(first([spent('anthropic', undefined), codex]), ['openai-codex/b', hour]);
  assert.equal(first([spent('anthropic', undefined), spent('openai-codex', undefined)]), undefined);
  // One that has usage is taken at once; a provider with every account off never.
  assert.deepEqual(first([spent('anthropic', now + hour), account({ windows: [window({ left: 0.5 })] })]), ['openai-codex/b', 0]);
  assert.deepEqual(first([spent('anthropic', now + 2 * hour), { ...codex, key: 'k' }], new Map(), { 'openai-codex': ['k'] }), ['anthropic/a', 2 * hour]);
  // What omp was told counts where the figures show usage left; without either the refused model is not known to be out.
  assert.deepEqual(first([codex], new Map([['anthropic/a', now + 3 * hour]])), ['openai-codex/b', hour]);
  assert.equal(first([codex]), undefined);
  assert.equal(firstReset(workers, new Map(), undefined), undefined);
});

test('does not block on figures that cannot tell what is left now', () => {
  const now = Date.now();
  assert.deepEqual(choices({ accounts: [account()], error: 'offline' }), all);
  assert.deepEqual(choices({ accounts: [account({ fetchedAt: now - STALE_MS - 1000 })] }), all);
  assert.deepEqual(choices({ accounts: [account(), account({ id: 'y', fetchedAt: 0 })] }), all);
  assert.deepEqual(choices({ accounts: [account({ windows: [window({ shared: false })] })] }), all);
  assert.deepEqual(choices({ accounts: [account({ windows: [window({ resetsAt: now - 1000 })] })] }), all);
});
