import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import manifest from '../extension/manifest.json' with { type: 'json' };
import { NATIVE_HOST, type Endpoint } from '../shared/browser.ts';

// Chromium encodes each nibble of the first 128 bits as a letter from a to p.
const digest = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
export const origin = 'chrome-extension://' + digest.slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));

/** A one-shot host writes a preframed reply. No Node install or long-lived helper required. */
export function publishEndpoint(folder: string, endpoint: Endpoint) {
  const windows = process.platform === 'win32';
  const host = join(folder, windows ? 'discover.cmd' : 'discover');
  const script = windows ? '@echo off\r\ntype "%~dp0endpoint.bin"\r\n' : '#!/bin/sh\nexec /bin/cat "${0%/*}/endpoint.bin"\n';
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(host, script, { mode: 0o700 });
  if (!windows) chmodSync(host, 0o700);
  const payload = JSON.stringify(endpoint);
  const frame = Buffer.alloc(4 + Buffer.byteLength(payload));
  frame.writeUInt32LE(frame.length - 4);
  frame.write(payload, 4);
  const file = join(folder, 'endpoint.bin');
  writeFileSync(file + '.new', frame, { mode: 0o600 });
  renameSync(file + '.new', file);
  return JSON.stringify({ name: NATIVE_HOST, description: 'Arkride browser discovery', type: 'stdio', path: host, allowed_origins: [origin + '/'] });
}

export function registerBrowser(folder: string, endpoint: Endpoint) {
  const json = publishEndpoint(folder, endpoint);
  const filename = NATIVE_HOST + '.json';
  if (process.platform === 'win32') {
    const file = join(folder, filename);
    writeFileSync(file, json);
    for (const product of ['Google\\Chrome', 'Microsoft\\Edge']) {
      execFileSync('reg.exe', ['add', `HKCU\\Software\\${product}\\NativeMessagingHosts\\${NATIVE_HOST}`, '/ve', '/t', 'REG_SZ', '/d', file, '/f'], { windowsHide: true });
    }
  } else if (process.platform === 'darwin') {
    for (const product of ['Google/Chrome', 'Microsoft Edge']) {
      const path = join(homedir(), 'Library/Application Support', product, 'NativeMessagingHosts');
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, filename), json, { mode: 0o600 });
    }
  } else throw new Error('Browser access requires Windows or macOS.');
}

export function withdrawEndpoint(folder: string) {
  rmSync(join(folder, 'endpoint.bin'), { force: true });
}
