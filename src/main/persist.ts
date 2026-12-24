/** Reading and writing the saved state's failure cases, apart from Electron so that tests can run them. */
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const RETRY_MS = 10_000;

/** A line in `arkride.log`. Never throws: what is being logged may be a full or locked disk. */
export function appendLog(folder: string, message: string) {
  try {
    appendFileSync(join(folder, 'arkride.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Nowhere left to say it.
  }
}

/**
 * The object saved in `file`; no `data` when there is no file. One that does not hold an object is renamed, never
 * overwritten, and `damaged` is its new name. Throws when the file cannot be read or renamed.
 */
export function loadSaved(file: string): { data?: object; damaged?: string } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) return { data };
  } catch {
    // Damaged, as below.
  }
  const damaged = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  renameSync(file, damaged);
  return { damaged };
}

/**
 * Saving that never throws. A failure is reported once, then tried again at the next change and on a timer until it
 * succeeds; `flush` is the last try, on quit.
 */
export function createSaver(write: () => void, report: (error: Error) => void) {
  let failing = false;
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(timer);
    try {
      write();
      failing = false;
    } catch (error) {
      timer = setTimeout(save, RETRY_MS);
      if (failing) return;
      failing = true;
      report(error as Error);
    }
  };
  const flush = () => {
    if (failing) save();
    clearTimeout(timer);
  };
  return { save, flush };
}

/** Electron's asynchronous `safeStorage`, as far as a secret needs it. */
export interface Cipher {
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

/**
 * A secret stored encrypted, as base64, and held decrypted in memory. One that cannot be decrypted reads as empty
 * and is reported.
 */
export function createSecret(cipher: Cipher, report: () => void) {
  let value = '';
  let unreadable = false;
  let writes = 0;
  return {
    get value() {
      return value;
    },
    /** Something is stored and cannot be read: what tells it from nothing saved. */
    get unreadable() {
      return unreadable;
    },
    /** Takes what is saved. Resolves with a replacement to save when the system's key has changed. */
    async read(stored: string): Promise<string | undefined> {
      if (!stored) return;
      const before = writes;
      let decrypted;
      try {
        decrypted = await cipher.decryptStringAsync(Buffer.from(stored, 'base64'));
      } catch {
        if (writes !== before) return;
        unreadable = true;
        report();
        return;
      }
      // A secret entered in the meantime is the newer one.
      if (writes !== before) return;
      value = decrypted.result;
      if (!decrypted.shouldReEncrypt) return;
      try {
        const renewed = (await cipher.encryptStringAsync(value)).toString('base64');
        return writes === before ? renewed : undefined;
      } catch {
        return; // What is saved still decrypts; the next start tries again.
      }
    },
    /** Resolves with what to save. */
    async write(plain: string) {
      const stored = (await cipher.encryptStringAsync(plain)).toString('base64');
      writes++;
      value = plain;
      unreadable = false;
      return stored;
    },
  };
}
