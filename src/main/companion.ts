import { BrowserWindow, ipcMain, type IpcMainEvent, Menu, screen } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { clampCompanion, COMPANION_SIZE, type CompanionSession, type CompanionState, companionState } from '../shared/companion.ts';

const PAGE = join(__dirname, '../renderer/companion.html');
/** Streaming changes the sessions many times a second; the companion is told at most this often. */
const COALESCE_MS = 150;

interface Point {
  x: number;
  y: number;
}

export interface CompanionHost {
  /** The setting is on and the main window exists. */
  enabled(): boolean;
  sessions(): CompanionSession[];
  /** The user is looking at the main window. */
  focused(): boolean;
  /** Brings Arkride forward, on the session if one is shown. */
  open(sessionId?: string): void;
  /** Turns the setting off. */
  hide(): void;
  position(): Point | undefined;
  savePosition(position: Point): void;
}

/** The floating creature's window, and the state it is fed. Nothing runs while there is no window. */
export class Companion {
  #host: CompanionHost;
  #window: BrowserWindow | null = null;
  #timer: NodeJS.Timeout | undefined;
  #sent: CompanionState | undefined;
  #shown: string | undefined;
  /** Runs that ended before this have been seen. */
  #seenAt = 0;
  #suspended = false;

  constructor(host: CompanionHost) {
    this.#host = host;
    this.#on('companion:ready', () => {
      this.#sent = undefined;
      this.#send();
    });
    const open = (sessionId = this.#shown) => {
      this.#host.open(sessionId);
      this.seen();
    };
    this.#on('companion:open', id => {
      if (id === undefined || (typeof id === 'string' && this.#sent?.sessions?.some(row => row.id === id))) open(id);
    });
    this.#on('companion:menu', () => {
      const window = this.#window!;
      // On Windows, Escape goes to the foreground app unless the popup's owner has focus.
      if (process.platform === 'win32') {
        window.setFocusable(true);
        window.focus();
      }
      Menu.buildFromTemplate([
        { label: 'Open Arkride', click: () => open() },
        { label: 'Hide companion', click: () => this.#host.hide() },
      ]).popup({
        window,
        callback: () => {
          if (process.platform === 'win32' && !window.isDestroyed()) window.setFocusable(false);
        },
      });
    });
    this.#on('companion:move', (dx, dy) => {
      if (typeof dx === 'number' && typeof dy === 'number' && Number.isFinite(dx) && Number.isFinite(dy)) this.#move(dx, dy);
    });
    this.#on('companion:hover', over => {
      if (typeof over === 'boolean') this.#window!.setIgnoreMouseEvents(!over, { forward: true });
    });
    const settle = () => this.#window && this.#place(this.#window.getBounds(), screen.getDisplayMatching(this.#window.getBounds()).workArea);
    screen.on('display-removed', settle);
    screen.on('display-metrics-changed', settle);
  }

  /** Follows the setting. */
  apply() {
    if (!this.#host.enabled()) return this.destroy();
    if (!this.#window) this.#create();
  }

  destroy() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#window?.destroy();
    this.#window = null;
  }

  /** Call when a session may have changed. */
  refresh() {
    if (!this.#window) return;
    this.#timer ??= setTimeout(() => this.#send(), COALESCE_MS);
  }

  /** The user looked: what had finished is old news. */
  seen() {
    this.#seenAt = Date.now();
    this.refresh();
  }

  /** Out of the way of a screenshot. */
  suspend(suspended: boolean) {
    this.#suspended = suspended;
    if (suspended) this.#window?.hide();
    else this.#window?.showInactive();
  }

  #on(channel: string, run: (...args: unknown[]) => void) {
    ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
      if (this.#window && event.sender === this.#window.webContents && event.senderFrame?.url.split(/[?#]/)[0] === pathToFileURL(PAGE).href) run(...args);
    });
  }

  #create() {
    const saved = this.#host.position();
    const primary = screen.getPrimaryDisplay().workArea;
    // Clamping the far corner gives the bottom right.
    const position = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : { x: primary.x + primary.width, y: primary.y + primary.height };
    const { workArea } = screen.getDisplayMatching({ ...position, width: COMPANION_SIZE, height: COMPANION_SIZE });
    const window = new BrowserWindow({
      width: COMPANION_SIZE,
      height: COMPANION_SIZE,
      ...clampCompanion(position, workArea),
      show: false,
      transparent: true,
      backgroundColor: '#00000000',
      frame: false,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      // A click on it must not take the keyboard from whatever the user is typing in.
      focusable: false,
      acceptFirstMouse: true,
      title: 'Arkride companion',
      webPreferences: { preload: join(__dirname, 'companionPreload.cjs'), sandbox: true, contextIsolation: true },
    });
    this.#window = window;
    this.#seenAt = Date.now();
    this.#sent = undefined;
    window.setIgnoreMouseEvents(true, { forward: true });
    // Without `skipTransformProcessType`, macOS hides the Dock icon.
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    window.once('ready-to-show', () => {
      if (!this.#suspended) window.showInactive();
    });
    window.on('closed', () => {
      if (this.#window === window) this.#window = null;
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    void window.loadFile(PAGE);
  }

  #send() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#window) return;
    if (this.#host.focused()) this.#seenAt = Date.now();
    const { state, sessionId } = companionState(this.#host.sessions(), this.#seenAt);
    this.#shown = sessionId;
    if (isDeepStrictEqual(state, this.#sent)) return;
    this.#sent = state;
    this.#window.webContents.send('companion:state', state);
  }

  /** Always with its size: Windows changes it between displays of different scaling. */
  #place(position: Point, area: Electron.Rectangle) {
    const next = clampCompanion(position, area);
    this.#window!.setBounds({ ...next, width: COMPANION_SIZE, height: COMPANION_SIZE });
    return next;
  }

  #move(dx: number, dy: number) {
    const [x, y] = this.#window!.getPosition() as [number, number];
    // The display under the pointer, so that a drag can cross from one to the next.
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.#host.savePosition(this.#place({ x: x + dx, y: y + dy }, workArea));
  }
}
