// A prompt can include multiple base64-encoded pictures.
export const BROWSER_MAX_REQUEST_BYTES = 128 * 1024 * 1024;

export const NATIVE_HOST = 'dev.zerom.arkride';
export interface Endpoint {
  port: number;
  token: string;
  proof: string;
}
export interface TabState {
  tabs: BrowserTab[];
  control: boolean;
  profile: string;
}

export interface Profile {
  id: string;
  name: string;
}

export interface BrowserAccess {
  profiles: Profile[];
  selected?: string;
}

export interface BrowserStatus extends BrowserAccess {
  enabled: boolean;
  requests: Profile[];
  online: string[];
  control: boolean;
  error?: string;
}

export type BrowserActionRequest = 'status' | 'enable' | 'stop' | 'approve' | 'revoke' | 'select' | 'on' | 'off';

export const BROWSER_ACTIONS = ['list', 'read', 'screenshot', 'click', 'hover', 'type', 'select', 'press', 'scroll', 'dialog', 'navigate', 'open', 'back', 'reload', 'show', 'close'] as const;

export type BrowserAction = (typeof BROWSER_ACTIONS)[number];

export interface BrowserToolArgs {
  action: BrowserAction;
  tabId?: number;
  ref?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  url?: string;
  deltaY?: number;
  accept?: boolean;
}

/** An open tab that agents can use. */
export interface BrowserTab {
  id: number;
  title: string;
  url: string;
  /** The one the user is looking at, beside the side panel. */
  current: boolean;
}

/** Keep a stable array in the renderer: Electron copies values across the preload boundary. */
export function tabStore(setControl: (on: boolean, profile: string) => void) {
  let state: TabState = { tabs: [], control: false, profile: '' };
  const listeners = new Set<() => void>();
  const browser: Browser = {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tabs: () => state.tabs,
    controlOn: () => state.control,
    setControl: on => setControl(on, state.profile),
  };
  return {
    browser,
    update(next: TabState) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}
export interface Browser {
  /** Tells of changes to the tabs and to page control. */
  subscribe(listener: () => void): () => void;
  /** The same array until a tab changes. */
  tabs(): BrowserTab[];
  /** Whether agents may use the tabs. */
  controlOn(): boolean;
  setControl(on: boolean): void;
}

export type BrowserToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
