import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Browser, BrowserActionRequest, BrowserStatus, TabState } from '../shared/browser.ts';
import type { ImageAttachment, Push } from '../shared/types.ts';
import type { Handlers } from './main.ts';

export interface Bridge {
  browserAccess?: (action: BrowserActionRequest, id?: string) => Promise<BrowserStatus>;
  onBrowserTabs?: (listener: (state: TabState) => void) => void;
  /** Where a chosen or dropped file is on disk, or '' for one that is nowhere, like a pasted picture. */
  pathFor?: (file: File) => string;
  /** A picture of the screen the window is on, taken with the window out of the way. */
  screenshot?: () => Promise<ImageAttachment>;
  /** Available to both local composers, never the hosted web client. */
  browser?: Browser;
  call<K extends keyof Handlers>(method: K, ...args: Parameters<Handlers[K]>): Promise<Awaited<ReturnType<Handlers[K]>>>;
  onPush(listener: (message: Push) => void): void;
}

const bridge: Bridge = {
  browserAccess: (action, id) => ipcRenderer.invoke('browserAccess', action, id),
  onBrowserTabs: listener => {
    let updated = false;
    ipcRenderer.on('browserTabs', (_event, state: TabState) => {
      updated = true;
      listener(state);
    });
    void ipcRenderer.invoke('browserTabs').then(state => {
      if (!updated) listener(state);
    });
  },
  pathFor: file => webUtils.getPathForFile(file),
  screenshot: () => ipcRenderer.invoke('screenshot'),
  call: (method, ...args) => ipcRenderer.invoke('call', method, args),
  onPush: listener => void ipcRenderer.on('push', (_event, message: Push) => listener(message)),
};

contextBridge.exposeInMainWorld('arkride', bridge);
