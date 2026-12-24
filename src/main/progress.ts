import type { TodoPhase } from '../shared/types.ts';
import type { AgentEvent } from './wire.ts';

/** The first line of a progress report, as `PROGRESS_QUESTION` asks for it. */
const MARKER = /^Progress: (100|[1-9]?\d)%(?:\r?\n|$)/;

/** A side answer split into the estimate on its first line, if it has a valid one, and what the user reads. */
export function splitProgress(answer: string): { percent?: number; text: string } {
  const trimmed = answer.trim();
  const marker = MARKER.exec(trimmed);
  return marker ? { percent: Number(marker[1]), text: trimmed.slice(marker[0].length).trim() } : { text: trimmed };
}

/** Completed tasks among those not abandoned; unknown with none. */
export function todoPercent(phases: TodoPhase[]): number | undefined {
  let completed = 0;
  let total = 0;
  for (const phase of phases) {
    for (const { status } of phase.tasks) {
      if (status === 'abandoned') continue;
      total++;
      if (status === 'completed') completed++;
    }
  }
  if (total) return Math.round((completed / total) * 100);
}

/** How a worker without a todo tool ends a tool call's intent, as its brief asks. `labelOf` keeps it off the card. */
export const INTENT_MARKER = /: Progress: (100|[1-9]?\d)%$/;

/** The estimate a starting tool call's intent ends with, if any. */
export function intentPercent(event: AgentEvent): number | undefined {
  if (event.type !== 'tool_execution_start') return;
  const intent = event.intent || (event.args as { i?: unknown } | null | undefined)?.i;
  const marker = typeof intent === 'string' ? INTENT_MARKER.exec(intent) : null;
  if (marker) return Number(marker[1]);
}

/** The todo list an agent's live event carries, if it changed one. */
export function todosOf(event: AgentEvent): TodoPhase[] | undefined {
  if (event.type === 'todo_updated') return event.phases;
  if (event.type === 'tool_execution_end') return event.toolName === 'todo' && !event.isError ? event.result?.details?.phases : undefined;
  if (event.type !== 'message_end') return;
  const { role, toolName, isError, details } = event.message;
  return role === 'toolResult' && toolName === 'todo' && !isError ? details?.phases : undefined;
}
