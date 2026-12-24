import type { AccountIdentity, QuotaAccount } from '../shared/types.ts';

export const PROVIDERS: Record<string, string> = { anthropic: 'Anthropic', 'openai-codex': 'Codex', 'github-copilot': 'GitHub Copilot', 'google-gemini-cli': 'Gemini' };

export const planName = (plan: string | undefined) => (plan === 'prolite' ? 'Pro Lite' : plan && plan.charAt(0).toUpperCase() + plan.slice(1));

/** Every saved field has to agree. */
export const isPreferred = ({ identity }: QuotaAccount, saved: AccountIdentity | null | undefined) =>
  !!saved && !!identity && Object.entries(saved).every(([field, value]) => identity[field as keyof AccountIdentity] === value);

/** The email, with the end of an id when that does not tell it from the provider's other accounts. */
export function accountHint(account: QuotaAccount, siblings: QuotaAccount[]) {
  const emailOf = (entry: QuotaAccount) => entry.identity?.email ?? entry.email;
  const email = emailOf(account);
  if (email && siblings.filter(entry => emailOf(entry) === email).length === 1) return email;
  const { orgId, projectId, accountId } = account.identity ?? {};
  const differs = (['orgId', 'projectId', 'accountId'] as const).find(
    field => account.identity?.[field] && siblings.every(entry => entry === account || entry.identity?.[field] !== account.identity![field]),
  );
  const id = differs ? account.identity![differs] : (accountId ?? projectId ?? orgId);
  return [email, id && `…${id.slice(-6)}`].filter(Boolean).join(' ') || `Account ${siblings.indexOf(account) + 1}`;
}

export const identityText = ({ email, accountId, projectId, orgId }: AccountIdentity) =>
  [email, accountId && `Account ${accountId}`, projectId && `Project ${projectId}`, orgId && `Organization ${orgId}`].filter(Boolean).join('\n');
