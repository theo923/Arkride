// A namespace import: outside Electron, as under `node --test`, there are no named exports to link.
import * as electron from 'electron';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import type { DialogRequest } from '../shared/types.ts';

export type MessageBox = (win: BrowserWindow | undefined, options: MessageBoxOptions) => Promise<{ response: number }>;

const messageBox: MessageBox = (win, options) => (win ? electron.dialog.showMessageBox(win, options) : electron.dialog.showMessageBox(options));

/** Asked in the window and not yet answered. */
const pending = new Map<string, { request: DialogRequest; resolve(choice: number): void }>();

const send = (win: BrowserWindow, dialog: DialogRequest) => win.webContents.send('push', { type: 'dialog', dialog });

/** Asks in the window's own dialog, or in the system's while there is no window to see. Resolves with the chosen button. */
export function showDialog(win: BrowserWindow | null | undefined, request: DialogRequest, native = messageBox): Promise<number> {
  const open = win && !win.isDestroyed() ? win : undefined;
  if (open?.isVisible()) {
    const { promise, resolve } = Promise.withResolvers<number>();
    pending.set(request.id, { request, resolve });
    send(open, request);
    return promise;
  }
  const { kind = 'question', title = 'Arkride', message, detail, buttons, primary = 0, cancelId } = request;
  return native(open, { type: kind, title, message, detail, buttons, defaultId: primary, cancelId, noLink: true }).then(({ response }) => response);
}

export function resolveDialog(id: string, choice: number) {
  pending.get(id)?.resolve(choice);
  pending.delete(id);
}

/** For a page that has just loaded: it has seen none of what is still unanswered. */
export function resendDialogs(win: BrowserWindow) {
  for (const { request } of pending.values()) send(win, request);
}
