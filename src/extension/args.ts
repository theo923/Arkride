import { BROWSER_ACTIONS, type BrowserAction, type BrowserToolArgs } from '../shared/browser.ts';

const POINTED: readonly BrowserAction[] = ['click', 'hover', 'type', 'select', 'scroll'];

/** The address when it is a web page; nothing else may be opened. */
export function webUrl(value: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') throw new Error('url must be a full http:// or https:// address');
  return url.href;
}

/** False for pages Chrome and Edge keep extensions out of. */
export function controllable(address: string | undefined) {
  const url = address && URL.canParse(address) ? new URL(address) : undefined;
  const store =
    url &&
    (url.hostname === 'chromewebstore.google.com' ||
      (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore')) ||
      (url.hostname === 'microsoftedge.microsoft.com' && url.pathname.startsWith('/addons')));
  return !!url && !store && ['http:', 'https:', 'file:'].includes(url.protocol);
}

export function checkPage(address: string | undefined) {
  if (!controllable(address)) throw new Error(`The browser does not let extensions control this page (${address || 'no address'}). Use list and pass another tabId.`);
}

/** Checks what the model sent; the fields an action does not use are dropped. */
export function parseArgs(input: unknown): BrowserToolArgs {
  if (typeof input !== 'object' || !input) throw new Error('Invalid browser arguments');
  const { action, tabId, ref, x, y, text, key, url, deltaY, accept } = input as Record<string, unknown>;
  if (!BROWSER_ACTIONS.includes(action as BrowserAction)) throw new Error(`action must be one of ${BROWSER_ACTIONS.join(', ')}`);
  const args: BrowserToolArgs = { action: action as BrowserAction };
  if (tabId != null) {
    if (!Number.isSafeInteger(tabId) || (tabId as number) < 0) throw new Error('tabId must be a tab id from list');
    args.tabId = tabId as number;
  }
  if (POINTED.includes(args.action)) {
    if (ref != null) {
      if (typeof ref !== 'string' || !/^e[1-9]\d{0,8}$/.test(ref)) throw new Error('ref must be one from read, such as e12');
      if (x != null || y != null) throw new Error('Give either ref or x and y, not both');
      args.ref = ref;
    } else if (x != null || y != null) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || (x as number) < 0 || (y as number) < 0) throw new Error('x and y must both be positions in the viewport');
      args.x = x as number;
      args.y = y as number;
    } else if (args.action === 'click' || args.action === 'hover') {
      throw new Error(`${args.action} needs ref, or x and y`);
    }
  }
  switch (args.action) {
    case 'type':
      if (typeof text !== 'string') throw new Error('type needs text');
      args.text = text;
      break;
    case 'select':
      if (!args.ref || typeof text !== 'string') throw new Error('select needs ref, and the option as text');
      args.text = text;
      break;
    case 'dialog':
      if (typeof accept !== 'boolean') throw new Error('dialog needs accept: true for OK, false for Cancel');
      args.accept = accept;
      if (typeof text === 'string') args.text = text;
      break;
    case 'show':
    case 'close':
      // Never the tab the user happens to look at.
      if (args.tabId === undefined) throw new Error(`${args.action} needs tabId`);
      break;
    case 'press':
      if (typeof key !== 'string' || !key) throw new Error('press needs key');
      args.key = key;
      break;
    case 'scroll':
      if (!Number.isFinite(deltaY) || !deltaY) throw new Error('scroll needs deltaY: positive for down, negative for up');
      args.deltaY = deltaY as number;
      break;
    case 'navigate':
    case 'open':
      if (typeof url !== 'string') throw new Error(`${args.action} needs url`);
      args.url = webUrl(url);
      break;
  }
  return args;
}
