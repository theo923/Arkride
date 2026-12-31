import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import type { AgentMeta, AgentPatch, Item, ModelInfo, SessionState, TodoPhase, UiAnswer, UiRequest } from '../shared/types.ts';
import { cut, MAX_TEXT, OrbitWorkspace, validAnswer, type WorkspaceHost } from './orbitWorkspace.ts';

// Lets Orbit, the iPhone remote, work with Arkride's sessions as it does with omp's own: the same list and link that
// `omp collab list|link --json` print, and behind the link omp's collab protocol, version 3. What omp has no protocol
// for, the workers and the projects, is in orbitWorkspace.ts. Nothing leaves this computer: the link leads to this
// server, not to omp's relay.

const LOOPBACK = '127.0.0.1';
const PROTOCOL = 3;
const MAX_LISTED = 50;
const MAX_GUESTS = 8;
const MAX_BODY = 64 * 1024;
/** An action can carry pictures. */
const MAX_ACTION = 12 * 1024 * 1024;
const MAX_FRAME = 256 * 1024;
const MAX_QUEUED_BYTES = 64 * 1024 * 1024;
const HELLO_TIMEOUT = 5000;
const CHUNK = 100;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Before the encrypted part: four bytes the relay uses, zero here, then the IV. */
const HEAD_BYTES = 4 + IV_BYTES;

export interface OrbitSession {
  id: string;
  /** omp's own id of the conversation, once it has one: tells it from the same one open in omp. */
  ompId?: string;
  title: string;
  project: string;
  cwd: string;
  /** `provider/id`, or ''. */
  model: string;
  busy: boolean;
  needsInput: boolean;
}

export interface OrbitHost extends WorkspaceHost {
  /** Every session, the ones to show first first. */
  sessions(): OrbitSession[];
  prompt(id: string, text: string, queue: boolean): Promise<unknown>;
  abort(id: string): Promise<unknown>;
  answer(id: string, requestId: string, answer: UiAnswer): void;
  models(): Promise<ModelInfo[]>;
  setModel(id: string, model: string): Promise<unknown>;
  skills(id: string): Promise<{ name: string; description?: string }[]>;
}

const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** The model as omp's frames and Orbit's extension describe it. */
function modelOf(model: string, name?: string) {
  const slash = model.indexOf('/');
  return slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1), name } : undefined;
}

/** The omp message an item of the transcript shows, or undefined while it is unfinished or for the window only. */
function messageOf(item: Item) {
  switch (item.kind) {
    case 'user':
      return { role: 'user', content: [{ type: 'text', text: cut(item.text) }, ...(item.images ?? []).map(() => ({ type: 'image' }))] };
    case 'skill':
      return { role: 'user', content: item.prompt ?? `/skill:${item.name}` };
    case 'text':
      if (item.live || !item.text) return undefined;
      return { role: 'assistant', content: cut(item.text), ...(item.usage && { usage: { totalTokens: item.usage.tokens, cost: { total: item.usage.cost } } }) };
    case 'tool':
      if (item.status !== 'done' && item.status !== 'error') return undefined;
      return { role: 'toolResult', toolName: item.name, content: cut([item.intent, item.output].filter(Boolean).join('\n')), isError: item.status === 'error' };
    case 'notice': {
      const text = item.sender ? `Message from ${item.sender}:\n\n${item.text}` : item.text;
      return { role: 'toolResult', toolName: 'Arkride', content: cut(text), isError: item.level === 'error' };
    }
    default:
      return undefined;
  }
}

/** The question as omp asks a guest. A kind Orbit cannot answer keeps its name, and Orbit points to the computer. */
function requestOf(reqId: number, { method, title, message, options, optionDetails, prefill, secret, approval }: UiRequest) {
  const base = { reqId, title: [title, message].filter(Boolean).join('\n\n'), approval, prefill };
  if (method === 'confirm') return { ...base, kind: 'select', options: ['Yes', 'No'] };
  if (method === 'select') return { ...base, kind: 'select', options: options?.map((label, i) => ({ label, description: optionDetails?.[i]?.description })) };
  return { ...base, kind: method === 'input' && !secret ? 'editor' : method };
}

function answerOf(request: UiRequest, value: string): UiAnswer | undefined {
  if (request.method !== 'confirm') return validAnswer(request, { value });
  return value === 'Yes' || value === 'No' ? { confirmed: value === 'Yes' } : undefined;
}

/** One Orbit connection to one session. */
class Guest {
  readonly id: string;
  #socket: WebSocket;
  #key: Buffer;
  #writeToken: string;
  #host: OrbitHost;
  #control = false;
  /** Set while a snapshot is not sent yet: it will hold what changes meanwhile. */
  #syncing = true;
  #meta?: AgentMeta;
  #state?: SessionState;
  /** By item index, whether it was sent with its usage. */
  #sent = new Map<number, boolean>();
  #length = 0;
  /** The questions the guest was sent, by the number it knows each by: omp's collab numbers them. */
  #asked = new Map<number, string>();
  #lastQuestion = 0;
  #lastState = '';
  #lastTodos = '';
  /** Tells the entries of one snapshot, and the todo lists, from those before. */
  #epoch = 0;
  #todoCount = 0;

  constructor(id: string, socket: WebSocket, key: Buffer, writeToken: string, host: OrbitHost) {
    this.id = id;
    this.#socket = socket;
    this.#key = key;
    this.#writeToken = writeToken;
    this.#host = host;
    const timer = setTimeout(() => socket.terminate(), HELLO_TIMEOUT);
    socket.once('close', () => clearTimeout(timer));
    socket.on('error', () => socket.terminate());
    let greeted = false;
    socket.on('message', (data, binary) => {
      const frame = binary && Buffer.isBuffer(data) ? this.#open(data) : undefined;
      if (!frame) return socket.close(1008);
      if (greeted) return void this.#receive(frame).catch((error: Error) => this.#send({ t: 'error', message: error.message }));
      if (frame.t !== 'hello' || frame.proto !== PROTOCOL) return socket.close(1008);
      greeted = true;
      clearTimeout(timer);
      this.#control = typeof frame.writeToken === 'string' && same(frame.writeToken, this.#writeToken);
      void this.#sync();
    });
  }

  #open(data: Buffer): Record<string, unknown> | undefined {
    if (data.length < HEAD_BYTES + TAG_BYTES) return undefined;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(4, HEAD_BYTES));
      decipher.setAuthTag(data.subarray(-TAG_BYTES));
      const frame: unknown = JSON.parse(Buffer.concat([decipher.update(data.subarray(HEAD_BYTES, -TAG_BYTES)), decipher.final()]).toString());
      return typeof frame === 'object' && frame !== null ? (frame as Record<string, unknown>) : undefined;
    } catch {
      return undefined; // Another key, or not a frame.
    }
  }

  #send(frame: object) {
    const socket = this.#socket;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount >= MAX_QUEUED_BYTES) return socket.terminate();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const sealed = [cipher.update(JSON.stringify(frame)), cipher.final()];
    socket.send(Buffer.concat([Buffer.alloc(4), iv, ...sealed, cipher.getAuthTag()]), error => {
      if (error) socket.terminate();
    });
  }

  leave() {
    this.#send({ t: 'bye' });
    this.#socket.close();
  }

  /** Sends the session from the start: to a new guest, and after a `/clear`. */
  async #sync() {
    this.#syncing = true;
    let snapshot;
    try {
      snapshot = await this.#host.snapshot(this.id);
    } catch {
      return this.leave(); // Removed meanwhile.
    }
    const main = snapshot.agents.find(agent => agent.meta.kind === 'main');
    if (!main) return this.leave();
    this.#epoch++;
    this.#syncing = false;
    this.#meta = main.meta;
    this.#state = snapshot;
    this.#length = main.items.length;
    this.#sent.clear();
    this.#asked.clear();
    this.#lastTodos = JSON.stringify(snapshot.todos);
    const entries = main.items.flatMap((item, index) => this.#entry(index, item) ?? []);
    if (snapshot.todos.length) entries.push(this.#todoEntry(snapshot.todos));
    const state = this.#stateFrame();
    this.#lastState = JSON.stringify(state);
    this.#send({ t: 'welcome', proto: PROTOCOL, header: { id: this.id }, state, entryCount: entries.length, readOnly: !this.#control });
    for (let at = 0; at < entries.length; at += CHUNK) this.#send({ t: 'snapshot-chunk', entries: entries.slice(at, at + CHUNK), final: at + CHUNK >= entries.length });
    const last = main.items.at(-1);
    if (last) this.#live(last);
    this.#ask(snapshot.requests);
  }

  #todoEntry(phases: TodoPhase[]): object {
    return { id: `todo-${++this.#todoCount}`, type: 'custom', customType: 'user_todo_edit', data: { phases } };
  }

  /** The item as an entry, once: again only when its usage became known. */
  #entry(index: number, item: Item): object | undefined {
    const message = messageOf(item);
    if (!message) return undefined;
    const counted = 'usage' in message;
    if (this.#sent.has(index) && (this.#sent.get(index) || !counted)) return undefined;
    this.#sent.set(index, counted);
    return { id: `${this.#epoch}-${index}`, type: 'message', message };
  }

  #live(item: Item) {
    if (item.kind === 'text' && item.live && item.text) this.#send({ t: 'event', event: { type: 'message_update', message: { role: 'assistant', content: item.text.slice(-MAX_TEXT) } } });
  }

  #stateFrame() {
    const { status, thinking, contextPercent, contextWindow } = this.#meta!;
    const model = this.#host.sessions().find(entry => entry.id === this.id)?.model ?? '';
    return {
      isStreaming: status === 'running' || status === 'waiting',
      queuedMessageCount: this.#state!.queued.length,
      model: modelOf(model),
      thinkingLevel: thinking,
      contextUsage: contextWindow && contextPercent !== undefined ? { tokens: Math.round((contextWindow * contextPercent) / 100), contextWindow } : undefined,
    };
  }

  #ask(requests: UiRequest[]) {
    if (!this.#control) return;
    const fresh = new Map(requests.map(request => [request.id, request]));
    for (const [reqId, id] of this.#asked) {
      if (fresh.delete(id)) continue;
      this.#asked.delete(reqId);
      this.#send({ t: 'ui-request-end', reqId });
    }
    for (const [id, request] of fresh) {
      const reqId = ++this.#lastQuestion;
      this.#asked.set(reqId, id);
      this.#send({ t: 'ui-request', request: requestOf(reqId, request) });
    }
  }

  /** The session's record or its orchestrator changed. */
  refresh() {
    if (this.#syncing) return;
    const state = this.#stateFrame();
    const text = JSON.stringify(state);
    if (text === this.#lastState) return;
    const started = state.isStreaming && !(JSON.parse(this.#lastState) as typeof state).isStreaming;
    this.#lastState = text;
    if (started) this.#send({ t: 'event', event: { type: 'agent_start' } });
    this.#send({ t: 'state', state });
  }

  push(state: SessionState, patch: AgentPatch | undefined) {
    if (this.#syncing) return;
    if (patch && patch.length < this.#length) return void this.#sync();
    this.#state = state;
    if (patch) {
      this.#length = patch.length;
      if (patch.meta) this.#meta = patch.meta;
      for (const [index, item] of patch.items) {
        const entry = this.#entry(index, item);
        if (entry) this.#send({ t: 'entry', entry });
        else this.#live(item);
      }
    }
    const todos = JSON.stringify(state.todos);
    if (todos !== this.#lastTodos) {
      this.#lastTodos = todos;
      this.#send({ t: 'entry', entry: this.#todoEntry(state.todos) });
    }
    this.refresh();
    this.#ask(state.requests);
  }

  async #receive({ t, text, followUp, reqId, value }: Record<string, unknown>) {
    if (!this.#control) throw new Error('This link is view-only');
    if (t === 'abort') await this.#host.abort(this.id);
    else if (t === 'prompt' && typeof text === 'string' && text.trim()) await this.#host.prompt(this.id, text, followUp === true);
    else if (t === 'ui-response' && typeof value === 'string') {
      // Answered on the computer meanwhile, or not one of the choices.
      const id = this.#asked.get(reqId as number);
      const request = this.#state?.requests.find(entry => entry.id === id);
      const answer = request && answerOf(request, value);
      if (!answer) throw new Error('The question changed. Check it again.');
      this.#host.answer(this.id, request.id, answer);
    } else throw new Error('Unknown request');
  }
}

export class OrbitBridge {
  #host: OrbitHost;
  #workspace: OrbitWorkspace;
  /** Where Orbit finds the port and token of the running Arkride. */
  #file: string;
  #server?: Server;
  #ws = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
  #guests = new Set<Guest>();
  #port = 0;
  #token = '';
  /** Every link is derived from it, so a session keeps the same one for as long as this runs. */
  #secret = Buffer.alloc(0);

  /** `handOff` is for tests: see `OrbitWorkspace`. */
  constructor(folder: string, host: OrbitHost, handOff?: () => Promise<unknown>) {
    this.#file = join(folder, 'orbit.json');
    this.#host = host;
    this.#workspace = new OrbitWorkspace(host, handOff);
  }

  async start() {
    if (this.#server) return;
    const server = createServer((request, response) => {
      // Half an emoji, left where a text was cut, would make the whole answer unreadable on the phone.
      const answer = (status: number, body: object) =>
        response
          .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify(body, (_key, value: unknown) => (typeof value === 'string' ? value.toWellFormed() : value)));
      this.#handle(request).then(
        body => answer(body ? 200 : 404, body ?? { error: 'Not found' }),
        (error: Error) => answer(400, { error: error.message }),
      );
    });
    this.#server = server;
    server.maxConnections = 32;
    server.on('upgrade', (request, socket, head) => {
      const room = /^\/r\/([A-Za-z0-9_-]{22})\?role=guest$/.exec(request.url ?? '')?.[1];
      const id = room && this.#local(request) && this.#ws.clients.size < MAX_GUESTS && this.#host.sessions().find(entry => this.#derive('room', entry.id, 16) === room)?.id;
      if (!id) return socket.destroy();
      this.#ws.handleUpgrade(request, socket, head, client => {
        const guest = new Guest(id, client, Buffer.from(this.#derive('key', id, 32), 'base64url'), this.#derive('write', id, 16), this.#host);
        this.#guests.add(guest);
        client.once('close', () => this.#guests.delete(guest));
      });
    });
    try {
      server.listen(0, LOOPBACK);
      await once(server, 'listening');
      if (this.#server !== server) return void server.close(); // Turned off again meanwhile.
      this.#port = (server.address() as AddressInfo).port;
      this.#token = randomBytes(32).toString('base64url');
      this.#secret = randomBytes(32);
      writeFileSync(this.#file, JSON.stringify({ version: 1, pid: process.pid, port: this.#port, token: this.#token }), { mode: 0o600 });
    } catch (error) {
      if (this.#server === server) this.stop();
      throw error;
    }
  }

  stop() {
    if (!this.#server) return;
    rmSync(this.#file, { force: true });
    for (const guest of this.#guests) guest.leave();
    this.#server.close();
    this.#server.closeAllConnections();
    this.#server = undefined;
    this.#port = 0;
  }

  /** Not from a web page, which can reach this address too. */
  #local({ headers }: IncomingMessage) {
    return this.#port !== 0 && headers.host === `${LOOPBACK}:${this.#port}` && headers.origin === undefined;
  }

  #derive(kind: string, id: string, bytes: number) {
    return createHmac('sha256', this.#secret).update(`${kind}:${id}`).digest().subarray(0, bytes).toString('base64url');
  }

  async #handle(request: IncomingMessage): Promise<object | undefined> {
    const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (request.method !== 'POST' || !this.#local(request) || !token || !same(token, this.#token)) return undefined;
    const max = request.url === '/do' ? MAX_ACTION : MAX_BODY;
    let body = '';
    for await (const part of request.setEncoding('utf8')) {
      body += part;
      if (body.length > max) throw new Error('Request too large');
    }
    const input = JSON.parse(body) as Record<string, unknown>;
    if (request.url === '/list')
      return {
        version: 1,
        hosts: this.#host
          .sessions()
          .slice(0, MAX_LISTED)
          .map(session => this.#row(session)),
      };
    if (request.url !== '/link' && request.url !== '/ask') return this.#workspace.handle(request.url, input);
    const session = this.#host.sessions().find(entry => entry.id === input.id);
    if (!session) return undefined;
    if (request.url === '/link') return this.#link(session, input.view === true);
    return this.#ask(session, input);
  }

  /** As in `omp collab list --json`, with `project` and `ompSessionId` added. */
  #row({ id, ompId, title, project, cwd, model, busy, needsInput }: OrbitSession) {
    return {
      instanceId: id,
      generation: 1,
      pid: process.pid,
      sessionId: id,
      ompSessionId: ompId,
      sessionName: title,
      project,
      cwd,
      model,
      busy,
      inputRequired: needsInput,
      relayConnected: true,
      access: 'control',
    };
  }

  /** As in `omp collab link --json`: the room, then the key, which a control link follows with the write token. */
  #link({ id }: OrbitSession, view: boolean) {
    const secret = Buffer.concat([Buffer.from(this.#derive('key', id, 32), 'base64url'), ...(view ? [] : [Buffer.from(this.#derive('write', id, 16), 'base64url')])]);
    return {
      version: 1,
      instanceId: id,
      generation: 1,
      access: view ? 'view' : 'control',
      url: `http://${LOOPBACK}:${this.#port}/r/${this.#derive('room', id, 16)}.${secret.toString('base64url')}`,
    };
  }

  /** What Orbit's omp extension answers for a session in a terminal. */
  async #ask({ id, model, busy, needsInput }: OrbitSession, { op, expected, selector }: Record<string, unknown>): Promise<object> {
    switch (op) {
      case 'list':
        return { ok: true, current: modelOf(model), models: (await this.#host.models()).map(entry => modelOf(entry.id, entry.name)) };
      case 'set': {
        if (busy || needsInput || model !== expected || typeof selector !== 'string') return { ok: false };
        if (!(await this.#host.models()).some(entry => entry.id === selector)) return { ok: false };
        await this.#host.setModel(id, selector);
        return { ok: true, current: modelOf(this.#host.sessions().find(entry => entry.id === id)?.model ?? '') };
      }
      case 'skills':
        return { ok: true, skills: await this.#host.skills(id) };
      case 'todo':
        return { ok: true, phases: (await this.#host.snapshot(id)).todos };
      default:
        return { ok: false, reason: 'unsupported' };
    }
  }

  push(id: string, state: SessionState, main: AgentPatch | undefined) {
    for (const guest of this.#guests) if (guest.id === id) guest.push(state, main);
  }

  /** The session list changed. */
  refresh() {
    if (!this.#guests.size) return;
    const ids = new Set(this.#host.sessions().map(entry => entry.id));
    for (const guest of this.#guests) {
      if (ids.has(guest.id)) guest.refresh();
      else guest.leave();
    }
  }
}
