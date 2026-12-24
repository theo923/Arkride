import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { type ChatResponse, forLog, OpenWebUI, viewChat } from '../src/main/webui.ts';

type Reply = Partial<ChatResponse['chat']['history']['messages'][string]>;

function chat(reply: Reply, run_ids: string[] = []): ChatResponse {
  const question = { parentId: null, role: 'user', content: 'Is plex up?' };
  return { run_ids, chat: { history: { currentId: 'a', messages: { q: question, a: { parentId: 'q', role: 'assistant', ...reply } } } } };
}

test('a held tool call needs approval even though no run is active', () => {
  const view = viewChat(chat({ done: false, output: [{ type: 'function_call', call_id: 'c', name: 'restart', arguments: '{"name":"plex"}', status: 'requires_approval' }] }));
  assert.equal(view.running, false);
  assert.equal(view.pending, true);
  assert.deepEqual(view.items[1], { kind: 'tool', callId: 'c', name: 'restart', args: { name: 'plex' }, status: 'pending', output: '' });
});

test('a finished reply gives tool results, the answer and usage', () => {
  const view = viewChat(
    chat({
      done: true,
      content: 'Yes.',
      usage: { total_tokens: 42 },
      output: [
        { type: 'function_call', call_id: 'c', name: 'list', arguments: '{}', status: 'completed' },
        { type: 'function_call_output', call_id: 'c', output: [{ text: 'plex: running' }], status: 'completed' },
        { type: 'message', content: [{ text: 'Yes.' }], status: 'completed' },
      ],
    }),
  );
  assert.deepEqual([view.tokens, view.pending, view.items.map(item => item.kind)], [42, false, ['user', 'tool', 'text']]);
  assert.equal(view.items[1]?.kind === 'tool' && view.items[1].output, 'plex: running');
});

test('a failed reply reports its error', () => {
  const view = viewChat(chat({ done: true, content: '', error: { content: 'model not loaded' } }));
  assert.equal(view.error, 'model not loaded');
  assert.deepEqual(view.items.at(-1), { kind: 'notice', level: 'error', text: 'model not loaded' });
});

test('a catalog that cannot be listed says why, and the log line holds no key or server text', async t => {
  let status = 200;
  let replies: Record<string, unknown> = {};
  const server = createServer((request, response) => {
    response.writeHead(status);
    response.end(JSON.stringify(replies[request.url!]));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => void server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const settings = { url, model: '', toolIds: [], knowledgeIds: [], webSearch: false, approval: 'ask' as const };
  const catalog = () => new OpenWebUI(settings, 'sk-secret').catalog();
  const good = { '/api/models': { data: [{ id: 'm' }] }, '/api/v1/tools/': [], '/api/v1/knowledge/?page=1': { items: [] } };

  replies = good;
  assert.deepEqual((await catalog()).models, [{ id: 'm', name: 'm', toolIds: [], knowledge: [] }]);

  replies = { ...good, '/api/models': { data: [] } };
  await assert.rejects(catalog(), /lists no models/);

  replies = { ...good, '/api/v1/knowledge/?page=1': [] };
  await assert.rejects(catalog(), /unexpected reply to \/api\/v1\/knowledge/);

  status = 401;
  const echo = { detail: 'bad key sk-secret, run this' };
  replies = { '/api/models': echo, '/api/v1/tools/': echo, '/api/v1/knowledge/?page=1': echo };
  const refused = (await catalog().catch((error: Error) => error.message)) as string;
  assert.match(refused, /did not accept the API key .*: bad key \*\*\*, run this$/);
  assert.match(forLog(refused), /^Open WebUI did not accept the API key \(HTTP 401 from [^)]+\)$/);
});

test('pictures go to the model and into the saved message, and come back into the transcript', async t => {
  let body: { messages: unknown; user_message: { content: string; files: unknown } } | undefined;
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', chunk => (text += chunk));
    request.on('end', () => {
      body = JSON.parse(text);
      response.end('{"chat_id":"c"}');
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => void server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const webui = new OpenWebUI({ url, model: 'm', toolIds: [], knowledgeIds: ['k'], webSearch: false, approval: 'ask' }, 'key');

  await webui.send('look', null, undefined, [{ mimeType: 'image/png', data: 'AAAA' }]);
  const data = 'data:image/png;base64,AAAA';
  assert.deepEqual(body!.messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: data } },
      ],
    },
  ]);
  assert.equal(body!.user_message.content, 'look');
  assert.deepEqual(body!.user_message.files, [
    { type: 'collection', id: 'k' },
    { type: 'image', url: data },
  ]);

  await webui.send('plain', null);
  assert.deepEqual(body!.messages, [{ role: 'user', content: 'plain' }]);

  const question = {
    parentId: null,
    role: 'user',
    content: 'look',
    files: [
      { type: 'image', url: data },
      { type: 'image', url: 'https://tracker.example/x.png' },
    ],
  };
  const view = viewChat({ chat: { history: { currentId: 'q', messages: { q: question } } } });
  assert.deepEqual(view.items, [{ kind: 'user', text: 'look', from: 'orchestrator', images: [data] }]);
});

test('a redirect is refused and its target is never asked', async t => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url!);
    // 307 keeps the method and body, so following it would aim the POST as well.
    if (!request.url!.startsWith('/target')) response.writeHead(307, { Location: '/target' });
    response.end('{}');
  });
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
  t.after(() => void server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const webui = new OpenWebUI({ url, model: 'm', toolIds: [], knowledgeIds: [], webSearch: false, approval: 'ask' }, 'key');

  await assert.rejects(webui.read('c'), /redirect/);
  await assert.rejects(webui.send('hi', null), /redirect/);
  assert.deepEqual(paths, ['/api/v1/chats/c', '/api/chat/completions']);
});
