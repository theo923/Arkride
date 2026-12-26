import type { Bridge } from '../main/preload.ts';
import { NATIVE_HOST, type TabState, type Browser } from '../shared/browser.ts';
import { connectSocket, RejectedError } from './bridge.ts';
import { channel } from './port.ts';
import { watchTabs } from './tabs.ts';
import { initTabIds } from './tabIds.ts';
import * as tools from './tools.ts';
import { outdated } from './update.ts';

const panels = new Set<(message: object) => void>();
const browser = navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome';
let name = browser;
let connection: { socket: WebSocket; bridge: Bridge } | undefined;
let connecting = false;
let reason = 'Looking for Arkride desktop…';
let retry: number | undefined;
let backoff = 1000;
let tabs: Browser;
const initialized = initialize();
async function initialize() {
  await Promise.all([tools.init(), initTabIds()]);
  tabs = watchTabs();
  tabs.subscribe(publish);
  const stored = await chrome.storage.local.get('profileSecret');
  const secret = typeof stored.profileSecret === 'string' ? stored.profileSecret : crypto.randomUUID();
  if (!stored.profileSecret) {
    // Permission to control pages with a panel open did not cover background access.
    tools.setControl(false);
    await chrome.storage.local.set({ profileSecret: secret, control: false });
    await chrome.storage.local.remove('desktop');
    await chrome.storage.session.remove('desktop');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  name = `${browser} · ${Array.from(new Uint8Array(digest, 0, 4), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  return secret;
}
function broadcast(message: object) {
  for (const post of panels) post(message);
}
function state(): TabState {
  return { profile: name, tabs: tabs.tabs(), control: tabs.controlOn() };
}
function subscribePanels() {
  if (connection?.socket.readyState === WebSocket.OPEN) connection.socket.send(JSON.stringify({ subscribed: panels.size > 0 }));
}
function publish() {
  const snapshot = state();
  if (connection?.socket.readyState === WebSocket.OPEN) connection.socket.send(JSON.stringify({ tabs: snapshot.tabs, control: snapshot.control }));
  broadcast({ state: snapshot });
}
function offline(message: string) {
  connection = undefined;
  reason = message;
  broadcast({ offline: reason, name });
  clearTimeout(retry);
  retry = self.setTimeout(discover, backoff);
  backoff = Math.min(backoff * 2, 30000);
}
async function discover() {
  if (connecting || connection) return;
  connecting = true;
  clearTimeout(retry);
  try {
    const secret = await initialized;
    const { port, token, proof } = await chrome.runtime.sendNativeMessage(NATIVE_HOST, {});
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || !proof) throw new Error('No listener');
    if (await outdated()) {
      chrome.runtime.reload();
      return;
    }
    const socket = new WebSocket(`ws://127.0.0.1:${port}/arkride`);
    const { bridge } = await connectSocket(socket, token, () => offline('Connection interrupted. Reconnecting…'), tools, { proof, secret, browser });
    connection = { bridge, socket };
    backoff = 1000;
    bridge.onPush(push => broadcast({ push }));
    subscribePanels();
    publish();
    broadcast({ ready: true });
  } catch (error) {
    offline(error instanceof RejectedError ? 'Approve this profile in Settings → omp on the desktop.' : 'Open Arkride desktop and enable browser access in Settings → omp.');
  } finally {
    connecting = false;
  }
}
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'workspace') return;
  const post = channel(port, async text => {
    const { id, method, args, control, retry } = JSON.parse(text);
    if (retry) return void discover();
    if (typeof control === 'boolean') return tools.setControl(control);
    const current = connection;
    if (!current) return post({ id, error: 'Disconnected from Arkride desktop.' });
    try {
      const call = current.bridge.call as (method: string, ...args: unknown[]) => Promise<unknown>;
      const result = await call(method, ...args);
      if (connection === current) post({ id, result });
    } catch (error) {
      post({ id, error: (error as Error).message });
    }
  });
  panels.add(post);
  if (panels.size === 1) subscribePanels();
  port.onDisconnect.addListener(() => {
    panels.delete(post);
    if (!panels.size) subscribePanels();
  });
  if (connection) post({ ready: true, state: state() });
  else {
    post({ offline: reason, name });
    void discover();
  }
});
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
chrome.runtime.onStartup.addListener(discover);
chrome.runtime.onInstalled.addListener(discover);
chrome.alarms.onAlarm.addListener(discover);
// Alarms also wake a suspended worker when the desktop was closed for a while.
void chrome.alarms.create('discover', { periodInMinutes: 0.5 });
void discover();
