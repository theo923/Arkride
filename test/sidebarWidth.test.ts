import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_SIDEBAR, MIN_SIDEBAR, sidebarWidth } from '../src/renderer/sidebarWidth.ts';

test('a sidebar width stays inside its limits, and a broken one falls back to the default', () => {
  assert.equal(sidebarWidth(300.4), 300);
  assert.equal(sidebarWidth(10), MIN_SIDEBAR);
  assert.equal(sidebarWidth(5000), MAX_SIDEBAR);
  assert.equal(sidebarWidth(NaN), null);
  assert.equal(sidebarWidth(null), null);
});
