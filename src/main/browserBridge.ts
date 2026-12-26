import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { origin } from './nativeBrowser.ts';
import { BROWSER_MAX_REQUEST_BYTES, type BrowserToolArgs, type BrowserToolContent, type BrowserAccess, type BrowserStatus, type Endpoint, type Profile, type TabState } from '../shared/browser.ts';
import type { Push } from '../shared/types.ts';
const host = '127.0.0.1';
const maxQueuedBytes = 64 * 1024 * 1024;
const authTimeout = 5000;
const toolTimeout = 60_000;

type Call = (method: string, args: unknown[], profile?: () => string | undefined) => unknown;

export function dispatch(handlers: object, method: string, args: unknown[]) {
  if (typeof method !== 'string' || !Object.hasOwn(handlers, method)) throw new Error('Unknown method');
  if (!Array.isArray(args)) throw new Error('Invalid arguments');
  return (handlers as Record<string, (...args: unknown[]) => unknown>)[method](...args);
}

function send(socket: WebSocket, text: string) {
  if (socket.readyState !== WebSocket.OPEN) return;
  // A single snapshot can be large even when the reader is keeping up.
  if (socket.bufferedAmount >= maxQueuedBytes) return socket.terminate();
  socket.send(text, error => {
    if (error) socket.terminate();
  });
}

const newToken = () => randomBytes(32).toString('base64url');
/** Both are 43 ASCII characters. */
const sameToken = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));

function isTab(value: unknown) {
  const tab = value as Partial<TabState['tabs'][number]> | null;
  return Number.isSafeInteger(tab?.id) && typeof tab?.title === 'string' && typeof tab.url === 'string' && typeof tab.current === 'boolean';
}

function isContent(value: unknown): value is BrowserToolContent[] {
  return (
    Array.isArray(value) &&
    value.every(block => (block?.type === 'text' && typeof block.text === 'string') || (block?.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string'))
  );
}

interface PendingTool {
  socket: WebSocket;
  resolve(content: BrowserToolContent[]): void;
  reject(error: Error): void;
}

export class BrowserBridge {
  #call: Call;
  #onConnect: () => void;
  #server?: Server;
  #ws = new WebSocketServer({ noServer: true, maxPayload: BROWSER_MAX_REQUEST_BYTES, perMessageDeflate: false });
  #paired = new Set<WebSocket>();
  #subscribers = new Set<WebSocket>();
  #workers = new Map<string, { socket: WebSocket; state: TabState }>();
  #requests = new Map<string, { profile: Profile; expires: number }>();
  #access: BrowserAccess = { profiles: [] };
  #endpoint?: Endpoint;
  #changed: () => void;
  #tools = new Map<number, PendingTool>();
  #lastTool = 0;

  constructor(call: Call, onConnect: () => void, changed: () => void = () => {}) {
    this.#changed = changed;
    this.#call = call;
    this.#onConnect = onConnect;
  }

  get connected() {
    return this.#paired.size;
  }

  state(): TabState {
    return this.#workers.get(this.#access.selected ?? '')?.state ?? { profile: '', tabs: [], control: false };
  }

  status(): BrowserStatus {
    for (const [key, request] of this.#requests) if (request.expires <= Date.now()) this.#requests.delete(key);
    return { ...this.#access, enabled: !!this.#endpoint, online: [...this.#workers.keys()], requests: Array.from(this.#requests.values(), r => r.profile), control: this.state().control };
  }

  manage(action: 'approve' | 'revoke' | 'select' | 'on' | 'off', id: string) {
    const { profiles, selected } = this.#access;
    if (action === 'approve') {
      const request = this.#requests.get(id);
      if (!request || request.expires <= Date.now()) throw new Error('Request expired. Retry in the browser.');
      this.#requests.delete(id);
      profiles.push(request.profile);
      this.#access.selected ??= id;
    } else {
      const index = profiles.findIndex(p => p.id === id);
      if (index < 0) throw new Error('Unknown browser profile');
      if (action === 'select') this.#access.selected = id;
      else if (action === 'revoke') {
        profiles.splice(index, 1);
        if (selected === id) delete this.#access.selected;
        const worker = this.#workers.get(id);
        this.#workers.delete(id);
        if (worker) {
          this.#paired.delete(worker.socket);
          this.#subscribers.delete(worker.socket);
          worker.socket.close(1008);
        }
      } else if (action === 'on' || action === 'off') {
        const worker = this.#workers.get(id);
        if (!worker || selected !== id) throw new Error('The selected browser changed or disconnected.');
        send(worker.socket, JSON.stringify({ control: action === 'on' }));
      } else throw new Error('Unknown browser action');
    }
    this.#changed();
  }

  async start(access: BrowserAccess): Promise<Endpoint> {
    if (this.#server) throw new Error('Browser access already started');
    this.#access = access;
    const server = createServer((_request, response) => response.writeHead(404, { Connection: 'close' }).end());
    this.#server = server;
    server.maxConnections = 16;
    server.on('connection', socket => {
      const timer = setTimeout(() => socket.destroy(), authTimeout);
      socket.once('close', () => clearTimeout(timer));
      socket.once('upgradeAccepted', () => clearTimeout(timer));
    });
    server.on('upgrade', (request, socket, head) => {
      if (
        server !== this.#server ||
        request.url !== '/arkride' ||
        request.headers.host !== `${host}:${this.#endpoint?.port}` ||
        request.headers.origin !== origin ||
        this.#ws.clients.size - this.connected >= 4
      )
        return socket.destroy();
      this.#ws.handleUpgrade(request, socket, head, client => {
        socket.emit('upgradeAccepted');
        this.#accept(client, socket);
      });
    });
    server.on('error', () => {
      if (this.#server === server) this.stop();
    });
    server.listen(0, host);
    await once(server, 'listening');
    const address = server.address();
    if (server !== this.#server || !address || typeof address === 'string') {
      server.close();
      throw new Error('Browser access cancelled');
    }
    this.#endpoint = { port: address.port, token: newToken(), proof: newToken() };
    return this.#endpoint;
  }

  stop() {
    this.#endpoint = undefined;
    this.#access = { profiles: [] };
    this.#requests.clear();
    this.#workers.clear();
    this.#paired.clear();
    this.#subscribers.clear();
    this.#changed();
    this.#server?.close();
    this.#server?.closeAllConnections();
    this.#server = undefined;
    for (const socket of this.#ws.clients) socket.terminate();
  }

  /** No ambient NAS cookies: the first frame must carry a valid tab session. */
  acceptWeb(request: IncomingMessage, stream: Duplex, head: Buffer, authorize: (token: string) => number) {
    if (this.#ws.clients.size - this.connected >= 8) return stream.destroy();
    this.#ws.handleUpgrade(request, stream, head, socket => {
      this.#accept(socket, stream, authorize);
    });
  }

  #accept(socket: WebSocket, stream: Duplex, authorize?: (token: string) => number) {
    // Bound fragmented handshakes before ws assembles a full message.
    let bytes = 0;
    const limit = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 4096) socket.terminate();
    };
    stream.prependListener('data', limit);
    let heartbeat: NodeJS.Timeout | undefined;
    let discovered = false;
    let profile: string | undefined;
    const approvedProfile = () => {
      if (!profile || socket.readyState !== WebSocket.OPEN || this.#workers.get(profile)?.socket !== socket) return;
      return this.#access.profiles.find(entry => entry.id === profile)?.name;
    };
    let timer = setTimeout(() => socket.terminate(), authTimeout);
    socket.on('error', () => socket.terminate());
    socket.once('close', () => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      stream.off('data', limit);
      this.#paired.delete(socket);
      this.#subscribers.delete(socket);
      if (profile && this.#workers.get(profile)?.socket === socket) {
        this.#workers.delete(profile);
        this.#changed();
      }
      for (const tool of this.#tools.values()) if (tool.socket === socket) tool.reject(new Error('Browser disconnected. The action was not replayed.'));
    });
    let active = 0;
    socket.on('message', async (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const paired = this.#paired.has(socket);
      if (binary || !Buffer.isBuffer(data) || (!paired && data.length > 128)) return socket.close(1008);
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return socket.close(1008);
      }
      if (!paired) {
        const token = message?.token;
        const expiry = authorize && typeof token === 'string' ? authorize(token) : 0;
        if (authorize) {
          if (!(expiry > Date.now())) return socket.close(1008);
        } else if (!discovered) {
          if (!this.#endpoint || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !sameToken(token, this.#endpoint.token)) return socket.close(1008);
          discovered = true;
          return send(socket, JSON.stringify({ proof: this.#endpoint.proof }));
        } else {
          const { secret, browser } = message ?? {};
          if (typeof secret !== 'string' || !/^[-0-9a-f]{36}$/.test(secret) || !['Chrome', 'Edge'].includes(browser)) return socket.close(1008);
          const id = createHash('sha256').update(secret).digest('hex');
          if (!this.#access.profiles.some(p => p.id === id)) {
            if (this.#requests.size >= 16) this.#requests.delete(this.#requests.keys().next().value!);
            this.#requests.set(id, { profile: { id, name: `${browser} · ${id.slice(0, 8)}` }, expires: Date.now() + 90000 });
            return socket.close(1008);
          }
          profile = id;
          this.#workers.get(id)?.socket.terminate();
          this.#workers.set(id, { socket, state: { profile: id, tabs: [], control: false } });
        }
        clearTimeout(timer);
        stream.off('data', limit);
        if (authorize) {
          timer = setTimeout(() => socket.close(1008), expiry - Date.now());
          this.#subscribers.add(socket);
          // Keep idle workspaces connected through reverse proxies.
          heartbeat = setInterval(() => socket.ping(), 25_000);
        }
        this.#paired.add(socket);
        send(socket, JSON.stringify(authorize ? { ready: true, resume: token } : { ready: true }));
        if (profile) {
          // Application frames, not TCP keepalives, keep a Manifest V3 worker alive.
          heartbeat = setInterval(() => send(socket, '{"heartbeat":true}'), 20000);
          this.#changed();
        }
        this.#onConnect();
        return;
      }
      if (profile) {
        const worker = this.#workers.get(profile);
        if (worker?.socket !== socket) return socket.terminate();
        if (typeof message?.subscribed === 'boolean') {
          if (message.subscribed) this.#subscribers.add(socket);
          else this.#subscribers.delete(socket);
          return;
        }
        if (message?.tabs) {
          if (!Array.isArray(message.tabs) || typeof message.control !== 'boolean' || !message.tabs.every((tab: unknown) => isTab(tab))) return socket.close(1008);
          worker.state = { profile, tabs: message.tabs, control: message.control };
          if (profile === this.#access.selected) this.#changed();
          return;
        }
      }
      if (message?.toolResult) return this.#toolResult(socket, message.toolResult);
      const { id, method, args } = message ?? {};
      if (!Number.isSafeInteger(id) || typeof method !== 'string' || !Array.isArray(args)) return socket.close(1008);
      if (active >= 64) return send(socket, JSON.stringify({ id, error: 'Too many requests in progress. Try again shortly.' }));
      active++;
      try {
        const result = await this.#call(method, args, profile ? approvedProfile : undefined);
        send(socket, JSON.stringify({ id, result }));
      } catch (error) {
        send(socket, JSON.stringify({ id, error: error instanceof Error ? error.message : String(error) }));
      } finally {
        active--;
      }
    });
  }

  #toolResult(socket: WebSocket, { id, content, error }: { id?: unknown; content?: unknown; error?: unknown }) {
    const tool = this.#tools.get(id as number);
    if (tool?.socket !== socket) return;
    if (typeof error === 'string') tool.reject(new Error(error));
    else if (isContent(content)) tool.resolve(content);
    else tool.reject(new Error('The browser sent an invalid result'));
  }

  /** Explicit tab handles never fall back to the current profile, even after a disconnect. */
  async tool(args: BrowserToolArgs, signal: AbortSignal): Promise<BrowserToolContent[]> {
    signal.throwIfAborted();
    let worker = this.#workers.get(this.#access.selected ?? '');
    if (args.tabId != null) {
      const matches = [...this.#workers.values()].filter(entry => entry.state.tabs.some(tab => tab.id === args.tabId));
      if (matches.length !== 1) throw new Error('This tab is no longer available. Attach it again.');
      worker = matches[0];
    }
    const socket = worker?.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Connect and select a browser profile in Settings → omp.');
    const id = ++this.#lastTool;
    const { promise, resolve, reject } = Promise.withResolvers<BrowserToolContent[]>();
    const cancel = (reason: string) => {
      send(socket, JSON.stringify({ toolCancel: id }));
      reject(new Error(reason));
    };
    const onAbort = () => cancel('The browser action was cancelled');
    const timer = setTimeout(() => cancel('The browser did not answer within 60 seconds'), toolTimeout);
    signal.addEventListener('abort', onAbort);
    this.#tools.set(id, { socket, resolve, reject });
    send(socket, JSON.stringify({ tool: { id, args } }));
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      this.#tools.delete(id);
    }
  }

  push(push: Push) {
    if (!this.#subscribers.size) return;
    const text = JSON.stringify({ push });
    for (const socket of this.#subscribers) send(socket, text);
  }
}
