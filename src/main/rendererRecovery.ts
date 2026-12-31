import type { BrowserWindow } from 'electron';

/** Only the first renderer loss per window gets an unattended reload. */
export function watchRenderer(win: BrowserWindow, page: string, active: () => boolean, askRetry: () => Promise<boolean>) {
  let retried = false;
  let asking = false;
  let pending: Promise<void> | undefined;

  async function failed() {
    if (asking || !active()) return;
    asking = true;
    const retry = await askRetry();
    asking = false;
    if (retry) void load();
  }

  async function load() {
    if (pending || asking || !active()) return;
    const attempt = (pending = win.loadFile(page));
    try {
      await attempt;
    } catch {
      if (pending === attempt) void failed();
    } finally {
      if (pending === attempt) pending = undefined;
    }
  }

  win.webContents.on('render-process-gone', (_, { reason }) => {
    if (reason === 'clean-exit' || !active()) return;
    // The interrupted navigation may reject after the replacement starts.
    pending = undefined;
    if (retried) return void failed();
    retried = true;
    void load();
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.shift || !(input.control || input.meta) || input.alt || input.key.toLowerCase() !== 'r') return;
    event.preventDefault();
    if (!input.isAutoRepeat) void load();
  });
  void load();
  return () => {
    if (active() && win.webContents.isCrashed()) void load();
  };
}
