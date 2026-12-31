import type { Assignment } from './types.ts';

/** Only returned to the local desktop, never a native provider or remote catalog. */
export interface IsolatedProvider {
  id: string;
  name: string;
  model: string;
  modelName: string;
  projectId: string;
  baseUrl: string;
  alias?: string;
  workerAccess?: 'read-only' | 'read-write';
}

export type IsolatedInput = Omit<IsolatedProvider, 'id'> & { id?: string; apiKey: string };

export const ISOLATED_PROVIDER = /^\s*isolated(?:\/|:|$)/i;
export const isolatedModel = (id: string) => `isolated/${id}`;

export function isolatedId(model: string): string | undefined {
  return /^isolated\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(model)?.[1];
}

export function hasIsolated({ planner, workers }: Pick<Assignment, 'planner' | 'workers'>): boolean {
  return ISOLATED_PROVIDER.test(planner.model) || workers.some(worker => ISOLATED_PROVIDER.test(worker.model));
}
