import type { ModelChoice, ModelInfo, Quota, Settings } from './types.ts';

/** Older quota figures no longer say what is left now. */
export const STALE_MS = 15 * 60_000;

export const providerOf = (model: string) => model.slice(0, model.indexOf('/'));

/**
 * By provider, when an account that is turned on has usage again: 0 when one has some now or the figures cannot tell,
 * Infinity when they name no time or every account is turned off. Only windows shared by all of its models count.
 */
function providersFreeAt(quota: Quota | undefined, disabled: Settings['disabledAccounts'], now: number) {
  const free = new Map<string, number>();
  if (!quota || quota.error) return free;
  for (const { provider, key, windows, fetchedAt } of quota.accounts) {
    let at = 0;
    if (key && disabled?.[provider]?.includes(key)) at = Infinity;
    else if (now - fetchedAt <= STALE_MS) {
      for (const { shared, left, resetsAt = Infinity } of windows) if (shared && left <= 0 && resetsAt > now) at = Math.max(at, resetsAt);
    }
    free.set(provider, Math.min(at, free.get(provider) ?? Infinity));
  }
  return free;
}

/**
 * Which of `choices` to go on with once the first, the model just refused, is out of usage: the one that has usage
 * soonest, the earlier of equals, and when that is (`now` if it has some already). `refused` holds until when omp said
 * a model is refused, which counts even where the figures show usage left. Undefined when the first is not known to be
 * out, or nothing says when any of them has usage again.
 */
export function firstReset(
  choices: ModelChoice[],
  refused: ReadonlyMap<string, number>,
  quota: Quota | undefined,
  disabled?: Settings['disabledAccounts'],
  now = Date.now(),
): { choice: ModelChoice; at: number } | undefined {
  const free = providersFreeAt(quota, disabled, now);
  const freeAt = ({ model }: ModelChoice) => Math.max(free.get(providerOf(model)) ?? 0, refused.get(model) ?? 0, now);
  const [first, ...others] = choices.filter(choice => choice.model);
  if (!first || freeAt(first) === now) return undefined;
  const choice = others.reduce((best, other) => (freeAt(other) < freeAt(best) ? other : best), first);
  const at = freeAt(choice);
  return at === Infinity ? undefined : { choice, at };
}

/** The workers' models a rate-limited worker on `current` can move to. */
export function workerChoices(workers: ModelChoice[], current: string, models: ModelInfo[], quota?: Quota, disabled?: Settings['disabledAccounts']): ModelChoice[] {
  const available = new Set(models.map(model => model.id));
  const now = Date.now();
  const free = providersFreeAt(quota, disabled, now);
  return workers.filter(({ model }) => model !== current && available.has(model) && (free.get(providerOf(model)) ?? 0) <= now);
}
