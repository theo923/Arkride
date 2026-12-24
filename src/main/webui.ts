import { randomUUID } from 'node:crypto';
import type { ImageAttachment, Item, ToolStatus, WebuiCatalog, WebuiSettings } from '../shared/types.ts';

export interface ChatRef {
  chatId: string;
  /** The assistant message a follow-up continues from. */
  messageId: string;
}

export interface ChatView {
  items: Item[];
  running: boolean;
  /** A tool call is held until the user decides. */
  pending: boolean;
  error: string;
  tokens: number;
}

type Parts = string | { text?: string }[] | null | undefined;

interface OutputPart {
  type: string;
  status?: string;
  hidden?: boolean;
  content?: Parts;
  duration?: number;
  call_id?: string;
  name?: string;
  arguments?: string;
  output?: Parts;
}

interface ChatMessage {
  parentId: string | null;
  role: string;
  content?: string;
  files?: { type?: string; url?: string }[];
  done?: boolean;
  output?: OutputPart[];
  usage?: { total_tokens?: number };
  error?: { content?: string } | string | boolean | null;
}

export interface ChatResponse {
  run_ids?: string[];
  chat: { history: { currentId: string; messages: Record<string, ChatMessage> } };
}

interface Named {
  id: string;
  name?: string;
}

const textOf = (parts: Parts) => (Array.isArray(parts) ? parts.map(part => part.text ?? '').join('') : (parts ?? ''));

function parseArgs(text = '{}'): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { input: text }; // Still streaming, or the model wrote broken JSON.
  }
}

function toolStatus(call: OutputPart, result: OutputPart | undefined, live: boolean): ToolStatus {
  if (result) return result.status === 'failed' ? 'error' : 'done';
  if (call.status === 'pending' || call.status === 'requires_approval') return 'pending';
  return live ? 'running' : 'error';
}

function replyItems(message: ChatMessage): Item[] {
  const live = message.done === false;
  if (!message.output?.length) return message.content ? [{ kind: 'text', text: message.content, live }] : [];
  const results = new Map(message.output.filter(part => part.type === 'function_call_output').map(part => [part.call_id, part]));
  return message.output.flatMap((part): Item[] => {
    if (part.hidden) return [];
    const streaming = live && part.status === 'in_progress';
    switch (part.type) {
      case 'reasoning':
        return [{ kind: 'thinking', text: textOf(part.content), live: streaming, ms: part.duration && part.duration * 1000 }];
      case 'message':
        return [{ kind: 'text', text: textOf(part.content), live: streaming }];
      case 'function_call': {
        const result = results.get(part.call_id);
        const status = toolStatus(part, result, live);
        return [{ kind: 'tool', callId: part.call_id ?? '', name: part.name ?? '', args: parseArgs(part.arguments), status, output: textOf(result?.output) }];
      }
      default:
        return [];
    }
  });
}

function userItem(message: ChatMessage, from: 'you' | 'orchestrator'): Item {
  // Only pictures held in the chat itself: an address would have the app fetch what the server names.
  const images = (message.files ?? []).flatMap(({ type, url }) => (type === 'image' && url?.startsWith('data:image/') ? [url] : []));
  return { kind: 'user', text: message.content ?? '', from, ...(images.length > 0 && { images }) };
}

/** An error message as written to Arkride's log: without the server's words, or a password typed into the address. */
export const forLog = (message: string) => message.replace(/(\(HTTP \d+[^)]*\)): .*/s, '$1').replace(/\/\/[^/\s]*@/g, '//');

/** Reads the visible branch of an Open WebUI chat. */
export function viewChat(response: ChatResponse): ChatView {
  const { messages, currentId } = response.chat.history;
  const branch: ChatMessage[] = [];
  for (let message = messages[currentId]; message; message = messages[message.parentId ?? '']) branch.push(message);
  branch.reverse();
  const last = branch.at(-1);
  const items = branch.flatMap((message, index): Item[] => (message.role === 'user' ? [userItem(message, index === 0 ? 'orchestrator' : 'you')] : replyItems(message)));
  let error = '';
  if (last?.error) error = (typeof last.error === 'object' && last.error.content) || 'Open WebUI could not finish the reply';
  if (error) items.push({ kind: 'notice', level: 'error', text: error });
  return {
    items,
    running: !!response.run_ids?.length,
    pending: items.some(item => item.kind === 'tool' && item.status === 'pending'),
    error,
    tokens: branch.reduce((sum, message) => sum + (message.usage?.total_tokens ?? 0), 0),
  };
}

export class OpenWebUI {
  #settings: WebuiSettings;
  #base: string;
  #key: string;

  constructor(settings: WebuiSettings, key: string) {
    this.#settings = settings;
    this.#base = settings.url.replace(/\/+$/, '');
    this.#key = key;
  }

  chatUrl(chatId: string) {
    return `${this.#base}/c/${chatId}`;
  }

  /** `T` is the endpoint's documented reply. */
  async #call<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch(this.#base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      // A redirect would let the server aim requests at this PC or the LAN.
      redirect: 'error',
    }).catch((error: Error) => {
      if (signal?.aborted) throw error;
      const reason = (error.cause instanceof Error && error.cause.message) || error.message;
      throw new Error(`Cannot reach Open WebUI at ${this.#base}: ${reason}`);
    });
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Open WebUI sent a non-JSON reply to ${path} (HTTP ${response.status}). Check the address.`);
    }
    if (!response.ok) {
      const detail = data && typeof data === 'object' && 'detail' in data ? data.detail : data;
      const said = typeof detail === 'string' ? detail : JSON.stringify(detail);
      const refused = response.status === 401 ? `did not accept the API key (HTTP 401 from ${path})` : `refused ${path} (HTTP ${response.status})`;
      throw new Error(`Open WebUI ${refused}: ${this.#key ? said.replaceAll(this.#key, '***') : said}`);
    }
    return data as T;
  }

  /** The list an endpoint replies with: the whole reply, or its `field`. */
  async #list<T>(path: string, field?: string): Promise<T[]> {
    const reply = await this.#call<unknown>(path);
    const list = field ? (reply as Record<string, unknown> | null)?.[field] : reply;
    if (!Array.isArray(list)) throw new Error(`Open WebUI sent an unexpected reply to ${path}. Check the address, and that Open WebUI is up to date.`);
    return list as T[];
  }

  async catalog(): Promise<WebuiCatalog> {
    const [models, tools, knowledge] = await Promise.all([
      this.#list<Named & { info?: { meta?: { toolIds?: string[]; knowledge?: Named[] } } }>('/api/models', 'data'),
      this.#list<Named & { meta?: { description?: string } }>('/api/v1/tools/'),
      this.#list<Named>('/api/v1/knowledge/?page=1', 'items'),
    ]);
    if (!models.length) throw new Error('Open WebUI lists no models for this API key. Add one there, or give this account access to one.');
    const named = ({ id, name }: Named) => ({ id, name: name ?? id });
    return {
      models: models.map(model => ({
        ...named(model),
        toolIds: model.info?.meta?.toolIds ?? [],
        knowledge: (model.info?.meta?.knowledge ?? []).map(entry => named(entry).name),
      })),
      tools: tools.map(tool => ({ ...named(tool), description: tool.meta?.description ?? '' })),
      knowledge: knowledge.map(named),
    };
  }

  /** Starts a reply in a new chat, or in `previous`. Open WebUI runs its tools and keeps the chat. */
  async send(prompt: string, previous: ChatRef | null, signal?: AbortSignal, images: ImageAttachment[] = []): Promise<ChatRef> {
    const { model, toolIds, knowledgeIds, webSearch, approval } = this.#settings;
    const messageId = randomUUID();
    const parentId = previous?.messageId ?? null;
    const files = knowledgeIds.map(id => ({ type: 'collection', id }));
    const urls = images.map(({ mimeType, data }) => `data:${mimeType};base64,${data}`);
    const content = urls.length ? [{ type: 'text', text: prompt }, ...urls.map(url => ({ type: 'image_url', image_url: { url } }))] : prompt;
    const response = await this.#call<{ chat_id?: string } | null>(
      '/api/chat/completions',
      {
        model,
        messages: [{ role: 'user', content }],
        stream: true,
        chat_id: previous?.chatId,
        parent_id: parentId,
        // A saved chat is replayed from this message, so its pictures go here too.
        user_message: { id: randomUUID(), role: 'user', content: prompt, parentId, files: [...files, ...urls.map(url => ({ type: 'image', url }))] },
        id: messageId,
        session_id: `arkride-${randomUUID()}`,
        files,
        tool_ids: toolIds,
        features: { web_search: webSearch },
        params: { tool_approval_mode: approval },
        background_tasks: { title_generation: !previous, tags_generation: false, follow_up_generation: false },
      },
      signal,
    );
    const chatId = response?.chat_id ?? previous?.chatId;
    if (!chatId) throw new Error('Open WebUI did not open a chat for this request. Update it to a version with server-side runs.');
    return { chatId, messageId };
  }

  async read(chatId: string, signal?: AbortSignal) {
    return viewChat(await this.#call<ChatResponse>(`/api/v1/chats/${chatId}`, undefined, signal));
  }

  cancel(chatId: string) {
    return this.#call(`/api/v1/chats/${chatId}/runs/cancel`, {});
  }

  resolve(chat: ChatRef, callId: string, approve: boolean) {
    return this.#call(`/api/v1/chats/${chat.chatId}/messages/${chat.messageId}/resolve`, {
      call_id: callId,
      action: approve ? 'approve' : 'reject',
    });
  }
}
