import type { BrowserWindow, MessageBoxOptions } from 'electron';
import type { DialogRequest } from '../shared/types.ts';

export type MessageBox = (win: BrowserWindow | undefined, options: MessageBoxOptions) => Promise<{ response: number }>;

const messageBox: MessageBox = async (win, options) => {
  // The Node web service has no Electron installation.
  const { dialog } = await import('electron');
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
};

/** Asked in the window and not yet answered. */
const pending = new Map<string, { request: DialogRequest; resolve(choice: number): void }>();

const send = (win: BrowserWindow, dialog: DialogRequest) => win.webContents.send('push', { type: 'dialog', dialog });

/** Asks in the window's own dialog, or in the system's while there is no window to see. Resolves with the chosen button. */
export function showDialog(win: BrowserWindow | null | undefined, request: DialogRequest, native = messageBox): Promise<number> {
  const open = win && !win.isDestroyed() ? win : undefined;
  if (open?.isVisible()) return queueDialog(request, dialog => send(open, dialog));
  const { kind = 'question', title = 'Arkride', message, detail, buttons, primary = 0, cancelId } = request;
  return native(open, { type: kind, title, message, detail, buttons, defaultId: primary, cancelId, noLink: true }).then(({ response }) => response);
}

export function queueDialog(request: DialogRequest, deliver: (dialog: DialogRequest) => void) {
  const { promise, resolve } = Promise.withResolvers<number>();
  pending.set(request.id, { request, resolve });
  deliver(request);
  return promise;
}

export function pendingDialogs() {
  return Array.from(pending.values(), entry => entry.request);
}

export function resolveDialog(id: string, choice: number) {
  pending.get(id)?.resolve(choice);
  pending.delete(id);
}

/** For a page that has just loaded: it has seen none of what is still unanswered. */
export function resendDialogs(win: BrowserWindow) {
  for (const { request } of pending.values()) send(win, request);
}
