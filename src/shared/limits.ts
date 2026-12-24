import type { WorkerLimit } from './types.ts';

/** The most omp workers: running at once, and newly started for one user message. */
export const MAX_WORKERS = 5;
export const DEFAULT_WORKERS = 1;
/** The most at once when the number is left to the orchestrator. */
export const AUTO_WORKERS = 3;
/** Context tokens at which a worker is shaken. */
export const WORKER_SHAKE_AT = 150_000;
/** The same for the orchestrator, which on a 1M model would otherwise hardly ever be. */
export const ORCHESTRATOR_SHAKE_AT = 200_000;

/** Tokens a worker's task uses between two requests to wrap up or report back. */
export const WORKER_TOKEN_CHECK = 300_000;
/** A saved or typed token check as one Arkride accepts; 0 turns it off. */
export const clampTokenCheck = (tokens: unknown) => (typeof tokens === 'number' && Number.isFinite(tokens) ? Math.max(0, Math.trunc(tokens)) : WORKER_TOKEN_CHECK);

/** A saved or typed progress report interval as one Arkride accepts. 0, the default, is off: each report costs a model call. */
export const clampReportMinutes = (minutes: unknown) => (typeof minutes === 'number' && Number.isFinite(minutes) ? Math.min(1440, Math.max(0, Math.trunc(minutes))) : 0);

/** A saved or chosen worker limit as one Arkride accepts. */
export const clampWorkers = (limit: unknown): WorkerLimit => (limit === 'auto' ? limit : Math.min(MAX_WORKERS, Math.max(1, Math.trunc(Number(limit)) || DEFAULT_WORKERS)));

/** The number of workers omp may run at once under a limit. */
export const workerCap = (limit: WorkerLimit) => {
  const clamped = clampWorkers(limit);
  return clamped === 'auto' ? AUTO_WORKERS : clamped;
};
