import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishEndpoint, withdrawEndpoint } from '../src/main/nativeBrowser.ts';
import { initTabIds, localId, publicId } from '../src/extension/tabIds.ts';

test('native host emits one length-prefixed discovery frame, including from paths with spaces', t => {
  const folder = mkdtempSync(join(tmpdir(), 'arkride host '));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const endpoint = { port: 49201, token: 'a'.repeat(43), proof: 'b'.repeat(43) };
  const manifest = JSON.parse(publishEndpoint(folder, endpoint));
  assert.deepEqual(manifest.allowed_origins, ['chrome-extension://pofolhlbhhegndbgbpmfeebplbhcepcj/']);
  const frame = process.platform === 'win32' ? execFileSync('cmd.exe', ['/d', '/c', 'discover.cmd'], { cwd: folder }) : execFileSync(manifest.path);
  assert.equal(frame.readUInt32LE(), frame.length - 4);
  assert.deepEqual(JSON.parse(frame.toString('utf8', 4)), endpoint);
  withdrawEndpoint(folder);
  assert.equal(existsSync(join(folder, 'endpoint.bin')), false);
});

test('tab handles survive worker restarts but reject reused browser IDs in a new session', async () => {
  const session = { tabOffset: 2 ** 32 };
  Object.assign(globalThis, { chrome: { storage: { session: { get: async () => session } } } });
  await initTabIds();
  const tab = publicId(7);
  await initTabIds();
  assert.equal(localId(tab), 7);
  session.tabOffset = 2 ** 35;
  await initTabIds();
  assert.notEqual(publicId(7), tab);
  assert.throws(() => localId(tab), /different browser session/);
});
