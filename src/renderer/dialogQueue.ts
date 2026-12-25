// Apart from the component: store.ts feeds it, and Node's tests load store.ts without TSX.
import type { DialogRequest } from '../shared/types.ts';

export interface QueuedDialog {
  request: DialogRequest;
  answer(choice: number): void;
}

let queue: QueuedDialog[] = [];
const listeners = new Set<() => void>();

function update(next: QueuedDialog[]) {
  queue = next;
  for (const listener of listeners) listener();
}

function enqueue(request: DialogRequest, answer: (choice: number) => void) {
  update([...queue, { request, answer }]);
}

export function subscribeDialogs(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The dialog on show: the oldest unanswered. */
export const currentDialog = (): QueuedDialog | undefined => queue[0];

export function answerDialog(entry: QueuedDialog, choice: number) {
  update(queue.filter(other => other !== entry));
  entry.answer(choice);
}

/** Asks the user; resolves with the index of the chosen button. */
export function askDialog(request: Omit<DialogRequest, 'id'>): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  enqueue({ ...request, id: crypto.randomUUID() }, resolve);
  return promise;
}

/** A question from the main process, answered back to it. Sent again after a reload, so perhaps already queued. */
export function pushDialog(request: DialogRequest) {
  if (!queue.some(entry => entry.request.id === request.id)) enqueue(request, choice => void window.arkride.call('dialogResponse', request.id, choice));
}
