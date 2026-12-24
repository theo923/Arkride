import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Assignment, ModelChoice } from '../shared/types.ts';

/** The app was called Kulo. Moves its data folder to the new name, once, and returns the folder to use. */
export function adoptDataFolder(appData: string) {
  const folder = join(appData, 'Arkride');
  const old = join(appData, 'Kulo');
  if (existsSync(folder) || !existsSync(old)) return folder;
  try {
    renameSync(old, folder);
  } catch {
    // Held open, as by a Kulo that still runs: its single-instance lock is there too.
    return old;
  }
  return folder;
}

/** The saved state's file in `folder`, renamed from Kulo's name on first use. */
export function adoptStoreFile(folder: string) {
  const file = join(folder, 'arkride.json');
  const old = join(folder, 'kulo.json');
  if (!existsSync(file) && existsSync(old)) renameSync(old, file);
  return file;
}

/** Arkride used to save one `worker` choice; an empty model meant omp's default. */
export function migrateWorkers(saved: Assignment & { worker?: ModelChoice }) {
  if (!saved.worker) return;
  saved.workers = saved.worker.model ? [saved.worker] : [];
  delete saved.worker;
}

/** Open WebUI is untrusted: its models never run in omp, so no saved or new choice may name one. */
export function dropWebuiModels<T extends Pick<Assignment, 'planner' | 'workers'>>(saved: T): T {
  const isWebui = ({ model }: ModelChoice) => model.startsWith('open-webui/');
  saved.workers = saved.workers.filter(worker => !isWebui(worker));
  if (isWebui(saved.planner)) saved.planner = { model: '', thinking: '' };
  return saved;
}
