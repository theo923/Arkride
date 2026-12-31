// The worker extension embeds each function's source. Keep both independent of module scope.
export function containsSecret(text: string): boolean {
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?(?:PRIVATE KEY|SECRET KEY BLOCK)-----/i.test(text)) return true;
  if (/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/@?#]+@/i.test(text)) return true;
  if (/\beyJ[\w-]+\.[\w-]+\.[\w-]+/.test(text)) return true;
  if (/\b(?:bearer\s+(?!(?:token|auth(?:entication|orization)?|scheme)\b)[a-z0-9._~+/-]{4,}|(?:proxy-)?authorization["']?\s*:\s*["']?basic\s+[a-z0-9+/]+=*)/i.test(text)) return true;
  if (/\bsk[_-][a-z0-9_-]{8,}/i.test(text)) return true;

  // Match values, not a mention of the field, a type annotation or an environment lookup.
  const assignments =
    /(?:(?:\b|_)(?:api[ _-]?key|(?:(?:access|refresh|auth|session|id)[ _-]?)?token|(?:(?:client|api|app)[ _-]?)?secret|(?:private|secret|signing|access)[ _-]?key|password|passwd|pwd|passphrase|authorization)|密[碼码]|[密秘金私][鑰钥]|口令|令牌|憑證|凭证)["'`]?\s*(?:[:：=]|是|為|为)\s*(["'`]?)([^\s"'`,;})\]]+)/gi;
  for (const [, quote, value] of text.matchAll(assignments)) {
    if (!quote && /^(?:string|boolean|number|null|undefined|true|false|=+|>|process\.env\..+|\$\{?[\w.]+|[\w.]+\()$/i.test(value)) continue;
    return true;
  }

  // Unlabelled opaque values: avoid treating ordinary long identifiers as credentials.
  for (const [token] of text.matchAll(/[a-zA-Z0-9_+-]{24,}/g)) {
    if (/\d/.test(token) && /[a-z]/.test(token) && /[A-Z]/.test(token)) return true;
    if (/^[a-f0-9]{32,}$/i.test(token)) return true;
  }
  return false;
}

export function sensitiveFile(name: string): boolean {
  const part = name.toLowerCase().replace(/[. ]+$/, '');
  return (
    /\.env(?:$|[._-])/.test(part) ||
    /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.configstore|gcloud|\.vault|\.git|\.omp|\.terraform)$/.test(part) ||
    /^(?:\.?npmrc|\.yarnrc|\.?pypirc|pip\.conf|pip\.ini|[._]netrc|\.git-credentials|\.gitconfig|\.htpasswd|\.pgpass|\.my\.cnf|\.envrc|\.vault-token|kubeconfig|\.kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519|ed448|xmss))(?:$|[._-])/.test(
      part,
    ) ||
    /(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|auth|api[_-]?keys?|private[_-]?keys?|service[_-]?account|client[_-]?secret|kubeconfig)(?:$|[._-].*\.(?:json|toml|ya?ml|ini|conf|txt)$|\.(?:json|jsonl|xml|toml|ya?ml|ini|conf|cfg|properties|txt|csv|db|sqlite3?|bak)(?:\.|$))/.test(
      part,
    ) ||
    /\.(?:pem|key|p12|pfx|crt|cer|der|csr|p7b|p7c|jks|keystore|ppk|gpg|kdbx?|tfstate)(?:\.|$)/.test(part)
  );
}
