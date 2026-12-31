import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsSecret, sensitiveFile } from '../src/main/isolatedPolicy.ts';

test('Mixed worker rejects pasted credentials even inside prose and multiline data', () => {
  for (const text of [
    'use sk-' + 'invented',
    'only ' + 'MadeUp42'.repeat(4),
    'API_KEY=fixture',
    'export EXAMPLE_SECRET_ACCESS_KEY=fixture',
    'DB_PASSWORD = "test value"',
    '"clientSecret":\n  "fixture"',
    '{"access_token":"fixture"}',
    'Authorization: Basic ZmFrZQ==',
    'BEARER\nfixture',
    'https://example:fixture@example.invalid/',
    'eyJfake.payload.signature',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----\nfixture',
    '測試密碼：範例',
    '金鑰為範例',
    '我的令牌是示例',
    'API 密钥=示例',
  ])
    assert.equal(containsSecret(text), true, text);
});

test('Mixed worker can discuss authentication and inspect source without supplied credentials', () => {
  for (const text of [
    'Document how to rotate an API key and password. Explain Bearer token validation.',
    '檢查密碼及金鑰欄位',
    'interface Login { password: string; apiKey: string }',
    'const token = getToken(); const apiKey = process.env.API_KEY;',
    'if (password === input.password) return true;',
    'https://example.invalid/docs/auth',
    'function validateAuthorizationHeader() {}',
  ])
    assert.equal(containsSecret(text), false, text);
});

test('Mixed worker blocks secret-bearing path components, not similarly named source files', () => {
  for (const name of [
    '.ENV',
    '.env.local',
    '.env.example',
    '.envrc',
    'prod.env',
    '.SSH',
    'ID_ED25519',
    'id_rsa.bak',
    '.gnupg',
    'client.Key',
    'test.PEM',
    'test.pfx',
    'test.crt',
    '.kube',
    'kubeconfig',
    '.aws',
    '.docker',
    '.npmrc',
    '.pypirc',
    '.netrc',
    '.git-credentials',
    '.yarnrc.yml',
    'pip.conf',
    'credentials',
    'auth.json',
    'secrets.yaml',
    'service-account-test.json',
    'application_default_credentials.json',
    'client_secret_fixture.json',
    'demo.tfstate.backup',
  ])
    assert.equal(sensitiveFile(name), true, name);
  for (const name of ['src', 'env.ts', 'credentials.ts', 'token.test.ts', 'secretary.json', 'README.md', 'package.json']) assert.equal(sensitiveFile(name), false, name);
});
