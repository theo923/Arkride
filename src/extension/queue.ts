/** Runs browser actions one at a time, in the order they came. */
export class ToolQueue {
  #jobs = new Map<number, AbortController>();
  #tail: Promise<unknown> = Promise.resolve();

  /** `task` must check its signal before every input event: a cancelled one is no longer waited for. */
  run<T>(id: number, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const { signal } = controller;
    this.#jobs.set(id, controller);
    const { promise: aborted, reject } = Promise.withResolvers<never>();
    signal.addEventListener('abort', () => reject(signal.reason));
    const started = this.#tail.then(() => {
      signal.throwIfAborted();
      return task(signal);
    });
    const result = Promise.race([started, aborted]).finally(() => this.#jobs.delete(id));
    // A cancelled job that has not started keeps its place, so the running one is still waited for.
    const before = this.#tail;
    this.#tail = Promise.allSettled([before, result]);
    return result;
  }

  cancel(id: number) {
    this.#jobs.get(id)?.abort(new Error('The browser action was cancelled'));
  }

  clear(reason: string) {
    for (const controller of this.#jobs.values()) controller.abort(new Error(reason));
  }
}
