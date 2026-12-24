import { app, type BrowserWindow, Menu, nativeImage, Notification, Tray } from 'electron';
import { join } from 'node:path';

/** A session that is at work or waits for the user. */
export interface Work {
  title: string;
  needsInput: boolean;
}

/** Windows cuts a tray tooltip off after this many characters. */
const TOOLTIP_MAX = 127;
/** Held until clicked or dismissed: a collected notification loses its click handler. */
const notifications = new Set<Notification>();

let allowed = () => true;

/** `when` is asked before each notification, so a changed setting takes effect at once. */
export function allowNotifications(when: () => boolean) {
  allowed = when;
}

export function notify(title: string, body: string, onClick: () => void) {
  if (!allowed()) return;
  const notification = new Notification({ title, body });
  notifications.add(notification);
  notification.on('click', () => {
    notifications.delete(notification);
    onClick();
  });
  notification.on('close', () => notifications.delete(notification));
  notification.show();
}

function trayImage() {
  const file = process.platform === 'darwin' ? 'icon.png' : 'icon.ico';
  const path = app.isPackaged ? join(process.resourcesPath, file) : join(__dirname, '../../build', file);
  if (process.platform !== 'darwin') return path;
  // The menu bar shows 18 points; twice the pixels keep it sharp on a Retina display.
  const png = nativeImage.createFromPath(path).resize({ width: 36, height: 36 }).toPNG();
  return nativeImage.createFromBuffer(png, { scaleFactor: 2 });
}

function tooltip(work: Work[]) {
  if (!work.length) return 'Arkride: all work finished';
  const head = work.length === 1 ? 'Arkride: 1 session working' : `Arkride: ${work.length} sessions working`;
  const lines = work.map(({ title, needsInput }) => `${needsInput ? 'Needs input: ' : ''}${title || 'New session'}`);
  const text = [head, ...lines].join('\n');
  return text.length > TOOLTIP_MAX ? `${text.slice(0, TOOLTIP_MAX - 1)}…` : text;
}

/** The window while it is out of sight with work under way: a tray icon stands in for it. */
export class Background {
  #window: BrowserWindow;
  #work: () => Work[];
  #quit: () => void;
  #tray: Tray | null = null;
  #tooltip = '';
  #working = false;

  constructor(window: BrowserWindow, work: () => Work[], quit: () => void) {
    this.#window = window;
    this.#work = work;
    this.#quit = quit;
    window.on('show', () => this.dispose());
  }

  get hidden() {
    return this.#tray !== null;
  }

  hide() {
    this.#window.hide();
    if (this.#tray) return;
    this.#tray = new Tray(trayImage());
    this.#tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open', click: () => this.show() },
        { label: 'Quit', click: () => this.#quit() },
      ]),
    );
    this.#tray.on('click', () => this.show());
    this.#tooltip = '';
    this.#working = false;
    this.refresh();
  }

  show() {
    if (this.#window.isDestroyed()) return;
    if (this.#window.isMinimized()) this.#window.restore();
    this.#window.show();
    this.#window.focus();
  }

  /** Call when work may have changed. */
  refresh() {
    if (!this.#tray) return;
    const work = this.#work();
    const text = tooltip(work);
    if (text !== this.#tooltip) this.#tray.setToolTip((this.#tooltip = text));
    if (this.#working && !work.length) notify('Arkride', 'All work is finished', () => this.show());
    this.#working = work.length > 0;
  }

  dispose() {
    this.#tray?.destroy();
    this.#tray = null;
  }
}
