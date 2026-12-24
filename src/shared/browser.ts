// A prompt can include multiple base64-encoded pictures.
export const BROWSER_MAX_REQUEST_BYTES = 128 * 1024 * 1024;

/** How long paired panels can come back after the desktop quit for an update. */
export const HANDOVER_MS = 10 * 60_000;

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

/** The browser around the side panel. */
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
