/**
 * The account the user prefers per provider, expressed as omp's `auth.accountPolicies`: a soft ranking, so omp
 * still falls back to a sibling account when the preferred one is blocked, spent or not eligible for the model.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AccountIdentity, Settings } from '../shared/types.ts';

export interface AccountPolicy {
  provider: string;
  account: AccountIdentity;
  priority?: number;
  reservePct?: number;
  reclaimAbovePct?: number;
}

const FIELDS = ['email', 'accountId', 'projectId', 'orgId'] as const;
/** omp refuses a selector with none of these. */
const BASE_FIELDS = ['email', 'accountId', 'projectId'] as const;

/** The identity fields of anything omp reports about an account; undefined when omp could not select by them. */
export function identityOf(source: Partial<Record<keyof AccountIdentity, unknown>>): AccountIdentity | undefined {
  const identity: AccountIdentity = {};
  for (const field of FIELDS) {
    const value = source[field];
    if (typeof value === 'string' && value) identity[field] = value;
  }
  return BASE_FIELDS.some(field => identity[field]) ? identity : undefined;
}

/** omp's selector match: every field the selector sets is equal. */
export function selects(selector: AccountIdentity, identity: AccountIdentity) {
  return FIELDS.every(field => selector[field] === undefined || selector[field] === identity[field]);
}

/** Whether no identity field both set differs: the rule may be about the account, as far as omp's report of it tells. */
function compatible(rule: AccountIdentity, account: AccountIdentity) {
  return FIELDS.every(field => rule[field] === undefined || account[field] === undefined || rule[field] === account[field]);
}

/**
 * The user's rules with the preferred accounts ranked above their siblings. A rule that selects a preferred
 * account is raised in place: omp rejects two rules matching one account.
 */
function mergePolicies(policies: AccountPolicy[], preferred: [string, AccountIdentity][]): AccountPolicy[] {
  let merged = policies;
  for (const [provider, account] of preferred) {
    const rules = merged.filter(rule => rule.provider === provider);
    const exact = rules.filter(rule => selects(rule.account, account));
    const [mine] = exact;
    // Two rules selecting the account, or none but one that may: raising or adding would be a guess.
    if (exact.length > 1 || (!mine && rules.some(rule => compatible(rule.account, account)))) {
      throw new Error(
        `Cannot apply the preferred ${provider} account: omp's auth.accountPolicies has rules for ${provider} that may or may not be about it. Give each of those rules the same email, accountId and orgId as its account, with one rule per account, or clear the preference.`,
      );
    }
    // omp ranks an account without a rule at 0, and higher goes first.
    const priority = Math.max(0, ...rules.filter(rule => rule !== mine).map(rule => rule.priority ?? 0)) + 1;
    merged = mine ? merged.map(rule => (rule === mine ? { ...rule, priority } : rule)) : [...merged, { provider, account, priority }];
  }
  return merged;
}

/**
 * The `auth.accountPolicies` for a session's overlay, which replaces the user's list, so it holds that list too.
 * Undefined, without asking omp, when no account is preferred.
 */
export async function accountPolicies(omp: string, cwd: string, preferred: Settings['preferredAccounts']): Promise<AccountPolicy[] | undefined> {
  const wanted = Object.entries(preferred ?? {});
  if (!wanted.length) return undefined;
  let value: unknown;
  try {
    const { stdout } = await promisify(execFile)(omp, ['config', 'get', 'auth.accountPolicies', '--json'], { cwd, windowsHide: true, timeout: 30_000 });
    ({ value = [] } = JSON.parse(stdout) as { value?: unknown });
    if (!Array.isArray(value)) throw new Error();
  } catch {
    // omp's output may quote the settings, which name accounts: none of it goes into the message.
    throw new Error('Could not read the account policies omp is set up with (`omp config get auth.accountPolicies`), so the preferred account cannot be applied.');
  }
  return mergePolicies(value as AccountPolicy[], wanted);
}
