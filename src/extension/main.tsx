import { createRoot } from 'react-dom/client';
import type { Bridge } from '../main/preload.ts';
import { mount } from '../renderer/mount.tsx';
import { refreshWorkspace } from '../renderer/store.ts';
import { tabStore } from '../shared/browser.ts';
import type { Push } from '../shared/types.ts';
import { Bar } from './Bar.tsx';
import { channel } from './port.ts';
import './styles.css';

const root = createRoot(document.getElementById('root')!);
const bar = createRoot(document.getElementById('bar')!);
const pending = new Map<number, PromiseWithResolvers<unknown>>();
const listeners = new Set<(push: Push) => void>();
const tabs = tabStore(control => post({ control }));
let next = 0;
let mounted = false;
let online = false;
let post: (message: object) => void;
function offline(message: string, name: string) {
  online = false;
  for (const request of pending.values()) request.reject(new Error('Disconnected from Arkride desktop.'));
  pending.clear();
  document.getElementById('root')!.hidden = true;
  bar.render(
    <main className="pairing">
      <section>
        <div className="brand">
          <img src="icon.png" width="28" height="28" alt="" />
          Arkride
        </div>
        <h1>Connect to Arkride desktop</h1>
        <strong>{name}</strong>
        <p role="status" className="faint">
          {message}
        </p>
        <button className="primary" onClick={() => post({ retry: true })}>
          Retry now
        </button>
      </section>
    </main>,
  );
}
function attach() {
  const port = chrome.runtime.connect({ name: 'workspace' });
  post = channel(port, text => {
    const message = JSON.parse(text);
    if (message.offline) return offline(message.offline, message.name);
    if (message.state) tabs.update(message.state);
    if (message.ready) {
      online = true;
      document.getElementById('root')!.hidden = false;
      bar.render(<Bar />);
      if (mounted) void refreshWorkspace();
      else {
        mounted = true;
        mount(root);
      }
    } else if (message.push) {
      for (const listener of listeners) listener(message.push);
    } else if (message.id) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request?.reject(new Error(message.error));
      else request?.resolve(message.result);
    }
  });
  port.onDisconnect.addListener(() => {
    offline('Reconnecting to the browser…', '');
    setTimeout(attach, 1000);
  });
}
async function call(method: string, ...args: unknown[]) {
  if (!online) throw new Error('Disconnected from Arkride desktop.');
  if (method === 'openLink' && typeof args[0] === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(args[0])) {
    await chrome.tabs.create({ url: args[0], active: true });
    return;
  }
  const id = ++next;
  // Never transport shell input. Desktop consent determines the command.
  const message = { id, method, args: method === 'previewStart' ? [args[0]] : args };
  const request = Promise.withResolvers<unknown>();
  post(message);
  pending.set(id, request);
  return request.promise;
}
window.arkride = { browser: tabs.browser, call: call as Bridge['call'], onPush: listener => listeners.add(listener) };
attach();
