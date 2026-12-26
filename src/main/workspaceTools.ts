import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { get } from 'node:http';
import { stripVTControlCharacters } from 'node:util';
import { checkpoints, type CheckpointStore } from './checkpoints.ts';
import type { PreviewStatus } from '../shared/workspaceTools.ts';
import type { MissionHost } from './missionHost.ts';

interface Preview {
  command: string;
  cwd: string;
  port: number;
  log: string;
  child?: ChildProcess;
  exit?: string;
}
const previews = new Map<string, Preview>();
const locked = new Set<string>();
const loopback = '127.0.0.1';

export function checkpointBusy(id: string) {
  return locked.has(id);
}

function stop(preview: Preview) {
  const pid = preview.child?.pid;
  if (pid) {
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 5000 });
      if (result.status !== 0 && preview.child?.exitCode === null) throw new Error(result.stderr?.toString() || 'Cannot stop preview.');
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      }
    }
  }
  preview.child = undefined;
  preview.exit = 'Stopped';
}

export function cleanupPreviews(id?: string) {
  for (const [key, preview] of previews) {
    if (id !== undefined && key !== id) continue;
    try {
      stop(preview);
      previews.delete(key);
    } catch (error) {
      console.error('Could not stop preview', error);
    }
  }
}

async function status(preview: Preview): Promise<PreviewStatus> {
  const url = `http://${loopback}:${preview.port}/`;
  let ready = false;
  if (preview.child) {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const request = get(url, { method: 'HEAD', agent: false, signal: AbortSignal.timeout(1200) }, response => {
      response.destroy();
      resolve(true);
    });
    request.on('error', () => resolve(false));
    ready = await promise;
  }
  return { cwd: preview.cwd, command: preview.command, log: preview.log, url, running: !!preview.child, state: preview.exit ?? (ready ? 'Ready' : 'Starting') };
}

/** The command is entered explicitly by a desktop user; never interpret output as an address to open. */
export async function startPreview(id: string, cwd: string, command: string, validate: () => void) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2048 || command.includes('\0')) throw new Error('Enter a preview command.');
  const socket = createServer();
  socket.listen(0, loopback);
  await once(socket, 'listening');
  const { port } = socket.address() as AddressInfo;
  socket.close();
  if ([...previews.values()].some(preview => preview.child && preview.port === port)) throw new Error('Port already assigned. Start the preview again.');
  validate();
  if (previews.get(id)?.child) throw new Error('Stop the current preview first.');
  const child = spawn(command.replaceAll('{port}', String(port)).replaceAll('{host}', loopback), {
    cwd,
    env: { ...process.env, HOST: loopback, PORT: String(port), BROWSER: 'none' },
    shell: true,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const preview: Preview = { command, cwd, port, child, log: '' };
  previews.set(id, preview);
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      preview.log = (preview.log + stripVTControlCharacters(chunk)).slice(-24000);
    });
  child.once('error', error => {
    preview.exit = error.message;
    preview.child = undefined;
  });
  child.once('exit', (code, signal) => {
    if (!preview.child) return;
    preview.exit = `Exited (${signal ?? code})`;
    preview.child = undefined;
  });
  return status(preview);
}

export function workspaceTools(host: Pick<MissionHost, 'folder' | 'app' | 'cwd'>) {
  function session(id: string) {
    const item = host.app().sessions.find(item => item.id === id);
    if (!item) throw new Error('Session not found.');
    if (item.isolated && !item.hasCopy) throw new Error('This session has no working copy. Start another turn to create one.');
    return item;
  }
  function location(id: string) {
    session(id);
    return host.cwd(id);
  }
  async function withCheckpoint<T>(id: string, action: (store: CheckpointStore, idle: () => void) => Promise<T>) {
    const cwd = location(id);
    const item = session(id);
    const shared = host.app().sessions.filter(other => other.id === id || (!item.hasCopy && !other.hasCopy && other.projectId === item.projectId));
    function idle() {
      const app = host.app();
      if (
        location(id) !== cwd ||
        app.sessions.some(
          other =>
            (other.id === id || (!item.hasCopy && other.projectId === item.projectId && (!other.hasCopy || other.finalizing || other.mergingFiles))) &&
            (other.running || other.finalizing || other.inBatch || other.mergingFiles),
        )
      )
        throw new Error('Wait until the workspace is idle.');
      if ([...previews.values()].some(preview => preview.child && preview.cwd === cwd)) throw new Error('Stop the preview before using checkpoints.');
    }
    if (shared.some(other => locked.has(other.id))) throw new Error('A checkpoint operation is already in progress.');
    idle();
    for (const other of shared) locked.add(other.id);
    try {
      return await action(await checkpoints(host.folder, id, cwd), idle);
    } finally {
      for (const other of shared) locked.delete(other.id);
    }
  }
  return {
    async previewStart(id: string, command: string) {
      if (!process.versions.electron) throw new Error('Preview requires the desktop app.');
      const cwd = location(id);
      return startPreview(id, cwd, command, () => {
        const item = session(id);
        if (location(id) !== cwd || checkpointBusy(id) || item.finalizing || item.mergingFiles || item.inBatch) throw new Error('Workspace unavailable.');
      });
    },
    async previewStatus(id: string) {
      const preview = previews.get(id);
      if (preview && preview.cwd !== location(id)) cleanupPreviews(id);
      const active = previews.get(id);
      return active ? status(active) : null;
    },
    async previewStop(id: string) {
      const preview = previews.get(id);
      if (!preview) return null;
      stop(preview);
      return status(preview);
    },
    async checkpointList(id: string) {
      const cwd = location(id);
      return { cwd, entries: await (await checkpoints(host.folder, id, cwd)).list() };
    },
    async checkpointSave(id: string, name: string) {
      return withCheckpoint(id, store => store.create(name));
    },
    async checkpointCompare(id: string, key: string) {
      return withCheckpoint(id, store => store.compare(key));
    },
    async checkpointRestore(id: string, key: string, revision: string, selection: string[]) {
      return withCheckpoint(id, (store, idle) => store.restore(key, revision, selection, idle));
    },
  };
}
