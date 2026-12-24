import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadHistory } from '../src/main/history.ts';
import { Transcript } from '../src/main/transcript.ts';

// Shapes as omp 19.8 sends and saves them.
const reminder = (rule: string, text: string) =>
  `<system-reminder reason="rule_violation" rule="${rule}" path=".omp\\rules\\${rule}.md">\nUser-defined rule matched tool-call arguments. MUST comply.\n\n${text}\n</system-reminder>`;
const interrupt = (rule: string, text: string) =>
  `<system-interrupt reason="rule_violation" rule="${rule}" path=".omp\\rules\\${rule}.md">\nOutput interrupted: violated user-defined rule.\nMatched: "x"\nMUST comply:\n\n${text}\n</system-interrupt>`;

const skillPrompt = {
  role: 'custom',
  customType: 'skill-prompt',
  content: '[IMPORTANT: User invoked the "hello" skill]\n\n# Hello',
  display: true,
  details: { name: 'hello', prompt: '/skill:hello please' },
};

test('a triggered rule, a prose notice and a /skill: invocation become their own items', () => {
  const transcript = new Transcript();
  transcript.apply({
    type: 'ttsr_triggered',
    rules: [
      { name: 'a', content: 'Do not A.' },
      { name: 'b', content: 'Do not B.\n\nEver.' },
    ],
  });
  transcript.apply({ type: 'message_end', message: { role: 'custom', customType: 'ttsr-injection', display: false, content: reminder('c', 'Do not C.') } });
  transcript.apply({ type: 'message_end', message: skillPrompt });
  // The model is told about a triggered rule too; only the event shows it.
  transcript.apply({ type: 'message_end', message: { role: 'developer', content: [{ type: 'text', text: reminder('a', 'Do not A.') }] } });
  assert.deepEqual(transcript.items, [
    { kind: 'rule', name: 'a', text: 'Do not A.' },
    { kind: 'rule', name: 'b', text: 'Do not B.\n\nEver.' },
    { kind: 'rule', name: 'c', text: 'Do not C.' },
    { kind: 'skill', name: 'hello', prompt: '/skill:hello please' },
  ]);
});

test('a reloaded session shows the rules and skills the live one did', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'arkride-history-'));
  try {
    const entries: Record<string, unknown>[] = [
      { type: 'custom_message', customType: 'ttsr-injection', content: interrupt('a', 'Do not A.\n\nEver.'), display: false },
      { type: 'message', message: { role: 'developer', content: [{ type: 'text', text: `${reminder('b', 'Do not B.')}\n\n${reminder('c', 'Do not C.')}` }] } },
      { type: 'message', message: { role: 'developer', content: [{ type: 'text', text: '<system-reminder>\nYou stopped with 1 incomplete todo item\n</system-reminder>' }] } },
      { type: 'custom_message', customType: 'skill-prompt', content: skillPrompt.content, display: true, details: skillPrompt.details },
    ];
    const file = join(folder, 'session.jsonl');
    await writeFile(file, entries.map((entry, index) => JSON.stringify({ ...entry, id: `${index}`, parentId: index ? `${index - 1}` : null, timestamp: '2026-01-01T00:00:00Z' })).join('\n'));
    const { agents } = await loadHistory(file);
    assert.deepEqual(agents[0]!.transcript.items, [
      { kind: 'rule', name: 'a', text: 'Do not A.\n\nEver.' },
      { kind: 'rule', name: 'b', text: 'Do not B.' },
      { kind: 'rule', name: 'c', text: 'Do not C.' },
      { kind: 'skill', name: 'hello', prompt: '/skill:hello please' },
    ]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
