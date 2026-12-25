import type { Bridge } from '../main/preload.ts';
import { BROWSER_MAX_REQUEST_BYTES, type BrowserToolContent, HANDOVER_MS } from '../shared/browser.ts';
import type { Push } from '../shared/types.ts';

/** Where the desktop listens, with a pairing code's token or the one a pairing left to resume with. */
export interface Desktop {
  port: number;
  token: string;
}

/** What the desktop may ask of the browser. */
export interface Tools {
  run(id: number, args: unknown): Promise<BrowserToolContent[]>;
  cancel(id: number): void;
  /** The connection is gone. */
  stop(): void;
}

/** The desktop answered and refused the token. */
export class RejectedError extends Error {}

export function parseCode(code: string): Desktop {
  const match = /^([1-9]\d{0,4}):([A-Za-z0-9_-]{43})$/.exec(code);
  if (!match || Number(match[1]) > 65535) throw new Error('Paste the complete pairing code from Arkride desktop.');
  return { port: Number(match[1]), token: match[2]! };
}

export function checkRequestSize(text: string, limit = BROWSER_MAX_REQUEST_BYTES) {
  if (text.length * 3 <= limit) return;
  // Count only the extra UTF-8 bytes, without encoding another copy of a large attachment.
  let bytes = text.length;
  for (let i = 0; i < text.length && bytes <= limit; i++) {
    const point = text.codePointAt(i)!;
    if (point >= 0x80) bytes += point < 0x800 ? 1 : 2;
    if (point > 0xffff) i++;
  }
  if (bytes > limit) throw new Error('Message too large for the browser connection. Remove attachments or split the message and try again.');
}

const offline = 'Cannot reach Arkride. Keep the desktop app open and generate a new code.';
const expired = 'This code is invalid, expired or already used. Generate a new code in Arkride desktop.';

const open = (port: number) => new WebSocket(`ws://127.0.0.1:${port}/arkride`);

/** Waits for the desktop to come back after an update; false when it does not in time. */
export async function returned(port: number): Promise<boolean> {
  for (const end = Date.now() + HANDOVER_MS; Date.now() < end;) {
    const answer = Promise.withResolvers<boolean>();
    const socket = open(port);
    socket.onopen = () => answer.resolve(true);
    socket.onclose = () => answer.resolve(false);
    const back = await answer.promise;
    socket.close();
    if (back) return true;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return false;
}

/** `disconnected` is told whether the desktop left for an update. */
export async function connect({ port, token }: Desktop, tools: Tools, disconnected: (updating: boolean) => void): Promise<{ bridge: Bridge; resume: string }> {
  return connectSocket(open(port), token, disconnected, tools);
}

export async function connectSocket(socket: WebSocket, token: string, disconnected: (updating: boolean) => void, tools?: Tools) {
  const auth = Promise.withResolvers<{ bridge: Bridge; resume: string }>();
  const timer = setTimeout(() => auth.reject(new Error('Connection timed out. Generate a new code and try again.')), 10000);
  socket.onopen = () => socket.send(JSON.stringify({ token }));
  socket.onclose = event => auth.reject(event.code === 1008 ? new RejectedError(expired) : new Error(offline));
  socket.onmessage = event => {
    try {
      const { ready, resume } = JSON.parse(event.data);
      if (ready !== true || typeof resume !== 'string') return auth.reject(new Error(offline));
      clearTimeout(timer);
      socket.onopen = null;
      // Takes over the handlers now: messages right behind this one arrive before an await would continue.
      auth.resolve({ bridge: session(socket, tools, disconnected), resume });
    } catch {
      auth.reject(new Error(offline));
    }
  };
  try {
    return await auth.promise;
  } catch (error) {
    clearTimeout(timer);
    socket.onopen = null;
    socket.close();
    throw error;
  }
}

function session(socket: WebSocket, tools: Tools | undefined, disconnected: (updating: boolean) => void): Bridge {
  let nextId = 0;
  let updating = false;
  const pending = new Map<number, PromiseWithResolvers<unknown>>();
  const listeners = new Set<(message: Push) => void>();
  const lost = new Error(tools ? 'Disconnected from Arkride desktop.' : 'Disconnected from Arkride.');
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(lost);
    pending.clear();
    listeners.clear();
    tools?.stop();
    disconnected(updating);
  };
  async function runTool(id: number, args: unknown) {
    if (!tools) return socket.close();
    let toolResult;
    try {
      toolResult = { id, content: await tools.run(id, args) };
    } catch (error) {
      toolResult = { id, error: error instanceof Error ? error.message : String(error) };
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ toolResult }));
  }
  socket.onmessage = event => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      socket.close();
      return;
    }
    if (message?.push) {
      for (const listener of listeners) listener(message.push);
      return;
    }
    if (message?.updating) {
      updating = true;
      return;
    }
    if (message?.tool) return void runTool(message.tool.id, message.tool.args);
    if (message?.toolCancel !== undefined) return tools?.cancel(message.toolCancel);
    const request = pending.get(message?.id);
    if (!request) return;
    pending.delete(message.id);
    if (typeof message.error === 'string') request.reject(new Error(message.error));
    else request.resolve(message.result);
  };
  async function call(method: string, ...args: unknown[]) {
    if (socket.readyState !== WebSocket.OPEN) throw lost;
    if (!tools && method === 'openLink') {
      const url = args[0];
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    const id = ++nextId;
    const text = JSON.stringify({ id, method, args });
    checkRequestSize(text);
    socket.send(text);
    const request = Promise.withResolvers<unknown>();
    pending.set(id, request);
    return request.promise;
  }
  return {
    onPush: listener => {
      listeners.add(listener);
    },
    call: call as Bridge['call'],
  };
}
