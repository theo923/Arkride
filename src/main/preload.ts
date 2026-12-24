import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Browser } from '../shared/browser.ts';
import type { ImageAttachment, Push } from '../shared/types.ts';
import type { Handlers } from './main.ts';

export interface BrowserStatus {
  code?: string;
  expiresAt?: number;
  connected: number;
}

export interface Bridge {
  browserAccess?: (action: 'status' | 'pair' | 'stop') => Promise<BrowserStatus>;
  /** Where a chosen or dropped file is on disk, or '' for one that is nowhere, like a pasted picture. */
  pathFor?: (file: File) => string;
  /** A picture of the screen the window is on, taken with the window out of the way. */
  screenshot?: () => Promise<ImageAttachment>;
  /** Only in the side panel. */
  browser?: Browser;
  call<K extends keyof Handlers>(method: K, ...args: Parameters<Handlers[K]>): Promise<Awaited<ReturnType<Handlers[K]>>>;
  onPush(listener: (message: Push) => void): void;
}

const bridge: Bridge = {
  browserAccess: action => ipcRenderer.invoke('browserAccess', action),
  pathFor: file => webUtils.getPathForFile(file),
  screenshot: () => ipcRenderer.invoke('screenshot'),
  call: (method, ...args) => ipcRenderer.invoke('call', method, args),
  onPush: listener => void ipcRenderer.on('push', (_event, message: Push) => listener(message)),
};

contextBridge.exposeInMainWorld('arkride', bridge);
