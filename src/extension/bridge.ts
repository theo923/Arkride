import type { Bridge } from '../main/preload.ts';
import { BROWSER_MAX_REQUEST_BYTES, type BrowserToolContent } from '../shared/browser.ts';
import type { Push } from '../shared/types.ts';

/** What the desktop may ask of the browser. */
export interface Tools {
  run(id: number, args: unknown): Promise<BrowserToolContent[]>;
  cancel(id: number): void;
  setControl(on: boolean): void;
  /** The connection is gone. */
  stop(): void;
}

/** The desktop answered and refused the token. */
export class RejectedError extends Error {}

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

const offline = 'Cannot reach Arkride. Keep the desktop app open.';

export interface Identity {
  proof: string;
  secret: string;
  browser: string;
}

export async function connectSocket(socket: WebSocket, token: string, disconnected: () => void, tools?: Tools, identity?: Identity) {
  const auth = Promise.withResolvers<{ bridge: Bridge }>();
  let verified = !identity;
  const timer = setTimeout(() => auth.reject(new Error('Connection timed out.')), 10000);
  socket.onopen = () => socket.send(JSON.stringify({ token }));
  socket.onclose = event => auth.reject(event.code === 1008 ? new RejectedError('Access not approved.') : new Error(offline));
  socket.onmessage = event => {
    try {
      const { ready, proof } = JSON.parse(event.data);
      if (!verified && identity) {
        // A stale native endpoint may now belong to another process. Never send it the profile secret.
        if (!identity.proof || proof !== identity.proof) return auth.reject(new Error(offline));
        verified = true;
        socket.send(JSON.stringify({ secret: identity.secret, browser: identity.browser }));
        return;
      }
      if (ready !== true) return auth.reject(new Error(offline));
      clearTimeout(timer);
      socket.onopen = null;
      // Takes over the handlers now: messages right behind this one arrive before an await would continue.
      auth.resolve({ bridge: session(socket, tools, disconnected) });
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

function session(socket: WebSocket, tools: Tools | undefined, disconnected: () => void): Bridge {
  let nextId = 0;
  const pending = new Map<number, PromiseWithResolvers<unknown>>();
  const listeners = new Set<(message: Push) => void>();
  const lost = new Error(tools ? 'Disconnected from Arkride desktop.' : 'Disconnected from Arkride.');
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(lost);
    pending.clear();
    listeners.clear();
    tools?.stop();
    disconnected();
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
    if (typeof message?.control === 'boolean') return tools?.setControl(message.control);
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
