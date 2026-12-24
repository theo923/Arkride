import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { accessArgs, allowedAccounts, listAccounts, retryOverlay, toggled, withKeys } from '../src/main/accountAccess.ts';
import { accountPolicies } from '../src/main/accountPriority.ts';
import { parseQuota } from '../src/main/omp.ts';
import { workerChoices } from '../src/shared/workerChoices.ts';

const folder = mkdtempSync(join(tmpdir(), 'arkride-accounts-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** Stands in for omp: node runs the file `config` in the project folder, which answers only the command expected. */
function configured(output: string) {
  const script = `if (process.argv.slice(2).join(' ') !== 'get auth.accountPolicies --json') process.exit(1);\nprocess.stdout.write(${JSON.stringify(output)});\n`;
  writeFileSync(join(folder, 'config'), script);
}

const plus = { email: 'me@example.com', accountId: 'plus' };
const pro = { email: 'me@example.com', accountId: 'pro' };

const signedIn = (id: string, identity: object) => ({ id, provider: 'openai-codex', windows: [], fetchedAt: 0, identity });

test('an account gets a key only when exactly one fits it and it fits no other account', () => {
  const listed = [
    { provider: 'openai-codex', identityKey: 'email:A@x.test|account:1' },
    { provider: 'openai-codex', identityKey: 'email:b@x.test' },
    { provider: 'anthropic', identityKey: 'email:c@x.test' },
  ];
  const keys = (...accounts: Parameters<typeof withKeys>[0]) => withKeys(accounts, listed).map(account => account.key);
  assert.deepEqual(keys(signedIn('1', { email: 'a@X.test', accountId: '1' }), signedIn('2', { email: 'c@x.test' })), ['email:A@x.test|account:1', undefined]);
  assert.deepEqual(keys(signedIn('1', { email: 'b@x.test', accountId: '1' }), signedIn('2', { email: 'b@x.test', accountId: '2' })), [undefined, undefined]);
  assert.deepEqual(withKeys([signedIn('1', { email: 'a@x.test', accountId: '1' })], [...listed, { provider: 'openai-codex', identityKey: 'account:1' }])[0]!.key, undefined);
});

test('only the listed accounts that are on are allowed, and none when all are off', () => {
  const listed = ['a', 'b'].map(key => ({ provider: 'p', identityKey: key }));
  assert.deepEqual(allowedAccounts(listed, { p: ['a'], gone: ['z'] }), { p: ['b'] });
  assert.deepEqual(allowedAccounts(listed, { p: ['a', 'b'] }), { p: [] });
  assert.deepEqual(allowedAccounts(listed, { p: ['removed'] }), {});
  assert.deepEqual(accessArgs(join(folder, 'unused.ts'), {}), []);
  assert.deepEqual(toggled({ p: ['a'] }, 'p', 'a', true), {});
  assert.deepEqual(toggled({ p: ['a'] }, 'p', 'b', false), { p: ['a', 'b'] });
});

test('a failing account list rejects without repeating what omp printed', async () => {
  writeFileSync(join(folder, 'usage'), "process.stderr.write('secret@x.test'); process.exit(1);\n");
  await assert.rejects(listAccounts(process.execPath, folder), (error: Error) => /omp usage accounts/.test(error.message) && !error.message.includes('secret'));
});

test('swaps go to other providers in the order set, never to one that is all off, and keep the user chains', () => {
  const set = ['a/one:high', 'b/two', 'c/three'];
  assert.deepEqual(retryOverlay(set, ['a', 'd'], { c: [] }, { 'b/*': ['mine/x'] })?.fallbackChains, {
    'a/*': ['b/two'],
    'd/*': ['a/one:high', 'b/two'],
    'c/*': ['a/one:high', 'b/two'],
  });
  assert.equal(retryOverlay([], ['a'], {}, {}), undefined);
  assert.equal(retryOverlay(['a/one'], ['a'], {}, {}), undefined);
});

test('nothing preferred asks omp nothing', async () => {
  for (const preferred of [undefined, {}]) assert.equal(await accountPolicies('no-such-omp', folder, preferred), undefined);
});

test('the preferred account outranks its sibling either way round, and the rest of the rules stay', async () => {
  const other = { provider: 'anthropic', account: { email: 'me@example.com' }, priority: 9 };
  for (const [preferred, sibling] of [
    [plus, pro],
    [pro, plus],
  ]) {
    const theirs = { provider: 'openai-codex', account: sibling, priority: 3 };
    configured(JSON.stringify({ value: [other, theirs, { provider: 'openai-codex', account: { accountId: preferred.accountId }, reservePct: 20 }] }));
    assert.deepEqual(await accountPolicies(process.execPath, folder, { 'openai-codex': preferred }), [
      other,
      theirs,
      { provider: 'openai-codex', account: { accountId: preferred.accountId }, reservePct: 20, priority: 4 },
    ]);
    configured(JSON.stringify({ value: [theirs] }));
    assert.deepEqual(await accountPolicies(process.execPath, folder, { 'openai-codex': preferred }), [theirs, { provider: 'openai-codex', account: preferred, priority: 4 }]);
  }
});

test('rules that may be about the preferred account are not guessed between', async () => {
  const rule = (orgId: string) => ({ provider: 'anthropic', account: { email: plus.email, orgId }, priority: 1 });
  const read = (value: object[], account: object) => {
    configured(JSON.stringify({ value }));
    return accountPolicies(process.execPath, folder, { anthropic: account });
  };
  await assert.rejects(read([rule('a'), rule('b')], { email: plus.email }), /clear the preference/);
  await assert.rejects(read([rule('a')], { email: plus.email }), /clear the preference/);
  await assert.rejects(read([rule('a'), { provider: 'anthropic', account: { email: plus.email } }], { email: plus.email, orgId: 'a' }), /clear the preference/);
  // With the organization known, only its own rule is raised.
  assert.deepEqual(await read([rule('a'), rule('b')], { email: plus.email, orgId: 'b' }), [rule('a'), { ...rule('b'), priority: 2 }]);
});

test('a failed read says so without repeating what omp printed', async () => {
  for (const output of ['secret@example.com', JSON.stringify({ value: 'secret@example.com' })]) {
    configured(output);
    await assert.rejects(accountPolicies(process.execPath, folder, { 'openai-codex': plus }), (error: Error) => /account policies/.test(error.message) && !error.message.includes('secret'));
  }
});

test('an account has an identity only when it selects no other account', () => {
  const report = (metadata: object) => ({ provider: 'openai-codex', limits: [{ id: 'w', amount: { usedFraction: 0 } }], metadata });
  const identities = (reports: object[], accountsWithoutUsage: object[] = []) => parseQuota(JSON.stringify({ reports, accountsWithoutUsage })).map(account => account.identity);

  assert.deepEqual(identities([report(plus), report(pro)]), [plus, pro]);
  assert.deepEqual(identities([report({ accountId: 'team' }), report({ accountId: 'team', email: 'b@example.com' }), report({})]), [
    undefined,
    { accountId: 'team', email: 'b@example.com' },
    undefined,
  ]);
  assert.deepEqual(identities([report(plus)], [{ provider: 'openai-codex', type: 'oauth', ...plus }]), [undefined, undefined]);
  assert.deepEqual(identities([report(plus)], [{ provider: 'other', type: 'oauth', ...plus }]), [plus, plus]);
});

test('a connected account without figures can be chosen and blocks nothing', () => {
  const spent = { provider: 'openai-codex', fetchedAt: Date.now(), limits: [{ id: 'w', scope: { shared: true }, amount: { usedFraction: 1 } }], metadata: plus };
  const oauth = { provider: 'openai-codex', type: 'oauth' };
  const accounts = parseQuota(
    JSON.stringify({
      reports: [spent],
      accountsWithoutUsage: [{ ...oauth, ...pro }, oauth, { provider: 'openai-codex', type: 'api_key', accountId: 'key' }, { ...oauth, ...plus, usageAuthRejected: 401 }],
    }),
  );
  assert.deepEqual(
    accounts.map(({ identity }) => identity),
    [plus, pro],
  );
  assert.deepEqual([accounts[1]!.windows, accounts[1]!.fetchedAt], [[], 0]);
  const model = { model: 'openai-codex/m', thinking: '' };
  const models = [{ id: model.model, name: 'm', provider: 'openai-codex', thinking: [] }];
  assert.deepEqual(workerChoices([model], 'anthropic/x', models, { accounts }), [model]);
});
