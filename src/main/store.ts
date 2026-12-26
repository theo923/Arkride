import type { Cipher } from './persist.ts';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import type { Project, Settings } from '../shared/types.ts';
import { clampReportMinutes, clampTokenCheck, clampWorkers, DEFAULT_WORKERS, WORKER_TOKEN_CHECK } from '../shared/limits.ts';
import type { ArchivedProject } from './archive.ts';
import type { BrowserAccess } from '../shared/browser.ts';
import { adoptStoreFile, dropWebuiModels, migrateWorkers } from './migrate.ts';
import { appendLog, createSecret, loadSaved } from './persist.ts';
import { finishWork } from './openItems.ts';
import type { SessionRecord } from './session.ts';

interface Saved {
  projects: Project[];
  sessions: SessionRecord[];
  archived: ArchivedProject[];
  settings: Settings;
  /** Open WebUI API key, encrypted for this user account. */
  webuiKey: string;
  /** Desktop-only profile approvals, never included in a workspace snapshot. */
  browserAccess?: BrowserAccess;
  /** The user was told that closing the window leaves work running. */
  toldAboutTray?: boolean;
  /** Where the user left the companion's window. */
  companionPosition?: { x: number; y: number };
}

const EMPTY: Saved = {
  projects: [],
  sessions: [],
  archived: [],
  settings: {
    ompPath: '',
    maxWorkers: DEFAULT_WORKERS,
    workerTokenCheck: WORKER_TOKEN_CHECK,
    progressReportMinutes: 0,
    showProgressBars: true,
    desktopNotifications: true,
    defaults: { planner: { model: '', thinking: '' }, workers: [], approval: 'yolo' },
    webui: { url: '', model: '', toolIds: [], knowledgeIds: [], webSearch: false, approval: 'ask' },
  },
  webuiKey: '',
};

export class Store {
  readonly folder: string;
  data: Saved;
  /** Where a saved file that could not be parsed was moved; the app then started empty. */
  readonly damaged: string | undefined;
  #file: string;
  #key;

  constructor(folder: string, cipher: Cipher) {
    this.#key = createSecret(cipher, () => appendLog(folder, 'The saved Open WebUI key cannot be decrypted. It is kept until a new one is entered in Settings.'));
    this.folder = folder;
    mkdirSync(folder, { recursive: true });
    this.#file = adoptStoreFile(folder);
    const { data, damaged } = loadSaved(this.#file);
    this.damaged = damaged;
    this.data = (data as Saved | undefined) ?? structuredClone(EMPTY);
    this.data.archived ??= [];
    for (const session of this.data.sessions) if (session.pendingWork) finishWork(session, []);
    this.data.settings.maxWorkers = clampWorkers(this.data.settings.maxWorkers);
    this.data.settings.workerTokenCheck = clampTokenCheck(this.data.settings.workerTokenCheck);
    this.data.settings.progressReportMinutes = clampReportMinutes(this.data.settings.progressReportMinutes);
    this.data.settings.showProgressBars = this.data.settings.showProgressBars !== false;
    this.data.settings.desktopNotifications = this.data.settings.desktopNotifications !== false;
    Reflect.deleteProperty(this.data, 'browserHandover');
    Reflect.deleteProperty(this.data.settings, 'updateExtension');
    for (const saved of [this.data.settings.defaults, ...this.data.sessions, ...this.data.archived.flatMap(entry => entry.sessions)]) {
      migrateWorkers(saved);
      dropWebuiModels(saved);
    }
  }

  save() {
    this.data.settings.maxWorkers = clampWorkers(this.data.settings.maxWorkers);
    const next = `${this.#file}.new`;
    writeFileSync(next, JSON.stringify(this.data, null, 2));
    renameSync(next, this.#file);
  }

  /** Empty until `readWebuiKey` is done, and when the stored key cannot be decrypted. */
  get webuiKey() {
    return this.#key.value;
  }

  get webuiKeyUnreadable() {
    return this.#key.unreadable;
  }

  /** Decrypts the saved key; once at startup, after the app is ready. */
  async readWebuiKey() {
    const renewed = await this.#key.read(this.data.webuiKey);
    if (renewed) this.data.webuiKey = renewed;
  }

  async setWebuiKey(key: string) {
    this.data.webuiKey = await this.#key.write(key);
  }
}
