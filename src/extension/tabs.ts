import type { Browser, BrowserTab } from '../shared/browser.ts';
import { controllable } from './args.ts';
import { publicId } from './tabIds.ts';
import { controlOn, setControl, subscribe } from './tools.ts';

const listeners = new Set<() => void>();
let open: BrowserTab[] = [];
let reads = 0;

const notify = () => {
  for (const listener of listeners) listener();
};

async function read() {
  const turn = ++reads;
  const [tabs, [current]] = await Promise.all([chrome.tabs.query({ windowType: 'normal' }), chrome.tabs.query({ active: true, lastFocusedWindow: true })]);
  // A later event asked again, and its answer is the newer one.
  if (turn !== reads) return;
  const next = tabs.flatMap(tab => {
    const url = tab.url || tab.pendingUrl || '';
    return tab.id !== undefined && controllable(url) ? [{ id: publicId(tab.id), title: tab.title || url, url, current: tab.id === current?.id }] : [];
  });
  // Tabs also report sound, icons and loading, which change nothing here.
  if (JSON.stringify(next) === JSON.stringify(open)) return;
  open = next;
  notify();
}

/** What the composer attaches tabs from. Call once. */
export function watchTabs(): Browser {
  const { onActivated, onCreated, onRemoved, onUpdated } = chrome.tabs;
  for (const event of [onActivated, onCreated, onRemoved, onUpdated]) event.addListener(() => void read());
  chrome.windows.onFocusChanged.addListener(() => void read());
  subscribe(notify);
  void read();
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tabs: () => open,
    controlOn,
    setControl,
  };
}
