import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isolatedRoute } from '../src/renderer/isolatedRouting.ts';
import { routeCommand, takesAttachments } from '../src/shared/commands.ts';

const entry = { id: '11111111-1111-4111-8111-111111111111', name: 'Sample', model: 'sample', modelName: 'Sample model', baseUrl: 'https://example.invalid', projectId: 'first', alias: 'private' };

test('local slash alias targets just its configured worker, overriding project commands and leaving attachments out', () => {
  const routed = isolatedRoute('/PRIVATE:inspect\nchanges', [entry], 'first');
  assert.equal(routed?.text, `/isolated:${entry.id} inspect\nchanges`);
  assert.equal(takesAttachments(routed.text, []), false);
  assert.deepEqual(routeCommand(routed.text, []), { kind: 'arkride', name: 'isolated', args: 'inspect\nchanges' });
  assert.deepEqual(isolatedRoute('/isolated inspect', [entry], 'first'), { text: '/isolated inspect' });
});

test('alias cannot fall through to a different project, a queued prompt, or another provider', () => {
  const profiles = [entry, { ...entry, alias: 'other', projectId: 'second', id: '22222222-2222-4222-8222-222222222222' }];
  assert.ok(isolatedRoute('/private inspect', profiles, 'second')?.error);
  assert.ok(isolatedRoute('/queue:/private inspect', profiles, 'first')?.error);
  assert.ok(isolatedRoute('/private inspect', [{ ...entry, projectId: '' }], 'first')?.error);
  assert.equal(isolatedRoute('/privateer inspect', profiles, 'first'), undefined);
  assert.equal(isolatedRoute('/private inspect', undefined, 'first'), undefined);
});
