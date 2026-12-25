import { execFile, spawn } from 'node:child_process';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { access, constants } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const derive = promisify<string, Buffer, number, Buffer>(scrypt);
function equal(a: Buffer, b: Buffer) {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function ownerLogin(data: string) {
  const legacy = join(data, 'owner-password');
  const file = join(data, 'owner-hash');
  const code = join(data, 'setup-code');
  if (!existsSync(legacy) && !existsSync(file) && !existsSync(code)) writeFileSync(code, randomBytes(24).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  const pending = () => !existsSync(legacy) && !existsSync(file);
  let busy = false;
  return {
    pending,
    async authenticate(password: string, claim?: string) {
      if (busy || !password || password.length > 512) return false;
      busy = true;
      try {
        if (pending()) {
          if (password.length < 14 || !claim || !equal(Buffer.from(claim), Buffer.from(readFileSync(code, 'utf8').trim()))) return false;
          const salt = randomBytes(16);
          const hash = await derive(password, salt, 32);
          writeFileSync(file, Buffer.concat([salt, hash]), { mode: 0o600, flag: 'wx' });
          unlinkSync(code);
          return true;
        }
        if (claim !== undefined) return false;
        if (existsSync(file)) {
          const saved = readFileSync(file);
          return saved.length === 48 && equal(saved.subarray(16), await derive(password, saved.subarray(0, 16), 32));
        }
        return equal(Buffer.from(password), Buffer.from(readFileSync(legacy, 'utf8').trim()));
      } finally {
        busy = false;
      }
    },
  };
}

export async function readiness(root: string, omp: string, selfSigned: boolean) {
  const run = promisify(execFile);
  const [storage, git, runtime] = await Promise.all([
    access(root, constants.R_OK | constants.W_OK | constants.X_OK).then(
      () => 'Connected',
      () => 'Check mount and permissions',
    ),
    run('git', ['--version'], { timeout: 5000 }).then(
      async () => {
        try {
          await Promise.all(['user.name', 'user.email'].map(key => run('git', ['config', '--get', key], { timeout: 5000 })));
          return 'Configured';
        } catch {
          return 'Installed · identity unset';
        }
      },
      () => 'Unavailable',
    ),
    run(omp, ['--version'], { timeout: 5000 }).then(
      () => 'Ready',
      () => 'Unavailable',
    ),
  ]);
  return {
    'Arkride server': 'Ready',
    omp: runtime,
    'Project storage': storage,
    Git: git,
    HTTPS: selfSigned ? 'Self-signed certificate' : 'Server certificate installed',
    'Browser companion': 'Not connected (desktop only)',
  };
}

export async function importKey(omp: string, provider: string, key: string) {
  if (!['openai', 'anthropic', 'google', 'openrouter', 'mistral', 'groq'].includes(provider) || !key.trim() || key.length > 8192) throw new Error('Select a provider and enter an API key.');
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const failed = () => reject(new Error('omp could not save the key. Check omp and appdata permissions.'));
  const child = execFile(omp, ['auth', 'import', '-'], { timeout: 30000 }, error => (error ? failed() : resolve()));
  child.stdin!.on('error', failed).end(JSON.stringify({ version: 1, credentials: [{ provider, credential: { type: 'api_key', key: key.trim(), source: 'login' } }] }));
  return promise;
}

// omp 19.8 prompts for an optional enterprise domain before starting the public GitHub device flow.
export function deviceLogin(omp: string, response: ServerResponse) {
  const child = spawn(omp, ['login', 'github-copilot'], { timeout: 16 * 60 * 1000, stdio: ['pipe', 'pipe', 'ignore'] });
  response.setHeader('Content-Type', 'text/plain');
  response.setHeader('X-Accel-Buffering', 'no');
  let output = '',
    answered = false,
    sent = false;
  child.stdin.on('error', () => child.kill());
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output = (output + chunk).slice(-8192);
    if (!answered && output.includes('blank for github.com')) {
      answered = true;
      child.stdin.write('\n');
    }
    const code = /Enter code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(output);
    if (code && !sent) {
      sent = true;
      response.write(code[1] + '\n');
    }
  });
  response.on('close', () => {
    if (!response.writableEnded) child.kill();
  });
  child.on('error', () => response.end('failed'));
  child.on('close', status => {
    if (!response.writableEnded) response.end(sent && status === 0 && output.includes('Logged in to') ? 'done' : 'failed');
  });
}
