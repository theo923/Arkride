/**
 * An omp extension that asks a worker to wrap up or report back each time its task has used another `step` tokens.
 * It only ever adds a message the user can see in the worker's pane: it stops nothing and asks nobody.
 */
import { writeFileSync } from 'node:fs';

/** Tokens are summed as the session's figures are: input, output and cache writes, without cache reads. */
const extension = (step: number) => `export default function (pi) {
  let used = 0;
  let checked = 0;
  pi.on('message_end', ({ message }, ctx) => {
    if (ctx.agent.kind !== 'sub') return;
    // A new task or follow-up: the user's own words, or the orchestrator's message. Other workers' are neither.
    const text = typeof message.content === 'string' ? message.content : (message.content?.[0]?.text ?? '');
    if ((message.role === 'user' && !message.synthetic) || (message.role === 'custom' && text.startsWith('<irc>\\nIncoming IRC message from agent \`Main\`'))) {
      used = 0;
      checked = 0;
    }
    if (message.role !== 'assistant') return;
    const { input = 0, output = 0, cacheWrite = 0 } = message.usage ?? {};
    used += input + output + cacheWrite;
    const passed = Math.floor(used / ${step});
    // A message after the last step would wake a finished worker, so it waits for a step that goes on.
    const goesOn = message.stopReason === 'toolUse' && !message.content.some(block => block.type === 'toolCall' && block.name === 'yield');
    if (passed <= checked || !goesOn) return;
    checked = passed;
    pi.sendMessage(
      {
        customType: 'arkride-usage-check',
        display: true,
        content: 'Arkride usage check: you have used about ' + used.toLocaleString('en-US') + ' tokens on this task. If it is a code change and nothing is edited yet, stop researching and start. Otherwise finish the smallest version that meets the acceptance check. If much more is needed, stop and report what is done, what is left and why.',
      },
      { deliverAs: 'aside' },
    );
  });
}
`;

/** Writes the extension and returns omp's arguments for it; nothing when `step` turns the check off. */
export function workerCheckArgs(file: string, step: number) {
  if (!step) return [];
  writeFileSync(file, extension(step));
  return ['-e', file];
}
