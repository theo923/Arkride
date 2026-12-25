import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:https';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BrowserBridge } from './browserBridge.ts';
import type { Cipher } from './persist.ts';

export async function projectFolder(root: string, input?: string) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Enter a folder under /projects.');
  const base = await realpath(root);
  const path = await realpath(resolve(base, input));
  const local = relative(base, path);
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`) || !(await stat(path)).isDirectory()) throw new Error('Choose a directory under /projects.');
  return path;
}

function secret(data: string, name: string) {
  const file = join(data, name);
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' });
  const value = readFileSync(file, 'utf8').trim();
  if (!/^[\w-]{43}$/.test(value)) throw new Error(`Invalid ${name} file`);
  return value;
}

/** No OS keyring in Docker. Back up the key with the private data directory. */
export function webCipher(data: string): Cipher {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const key = Buffer.from(secret(data, 'webui.key'), 'base64url');
  return {
    async encryptStringAsync(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    async decryptStringAsync(stored) {
      const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
      decipher.setAuthTag(stored.subarray(-16));
      const result = Buffer.concat([decipher.update(stored.subarray(12, -16)), decipher.final()]).toString('utf8');
      return { result, shouldReEncrypt: false };
    },
  };
}

const types = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  }),
);

export function startWeb(data: string, renderer: string, bridge: BrowserBridge) {
  const assets = new Map(readdirSync(join(renderer, 'assets')).map(name => [name, join(renderer, 'assets', name)]));
  const password = Buffer.from(`Bearer ${secret(data, 'owner-password')}`);
  const sessions = new Map<string, number>();
  const server = createServer({ key: readFileSync(join(data, 'server.key')), cert: readFileSync(join(data, 'server.crt')) }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (request.method === 'POST' && request.url === '/login') {
      const given = Buffer.from(request.headers.authorization ?? '');
      if (request.headers.origin !== `https://${request.headers.host}` || given.length !== password.length || !timingSafeEqual(given, password)) return response.writeHead(401).end();
      const token = randomBytes(32).toString('base64url');
      for (const [id, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(id);
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
      sessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
      return response.writeHead(200, { 'Content-Type': 'text/plain' }).end(token);
    }
    // Only the public Vite shell is readable before sign-in. Never serve the backend bundle or appdata.
    const file = request.url === '/' ? 'index.html' : (request.url?.slice(1) ?? '');
    const type = types.get(extname(file));
    const asset = /^assets\/([\w.-]+)$/.exec(file);
    const path = file === 'index.html' ? join(renderer, 'index.html') : asset && assets.get(asset[1]);
    if (request.method !== 'GET' || !type || !path) return response.writeHead(404).end();
    response.setHeader('Content-Type', type);
    const stream = createReadStream(path);
    stream.on('error', () => (response.headersSent ? response.destroy() : response.writeHead(404).end()));
    response.on('close', () => stream.destroy());
    stream.pipe(response);
  });
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/arkride' || request.headers.origin !== `https://${request.headers.host}`) return socket.destroy();
    bridge.acceptWeb(request, socket, head, token => sessions.get(token) ?? 0);
  });
  server.listen(Number(process.env.ARKRIDE_PORT ?? 5800), process.env.ARKRIDE_HOST ?? '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') console.log(`Arkride HTTPS listening on port ${address.port}`);
  });
  return server;
}
