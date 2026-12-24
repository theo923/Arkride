/*
 * The orchestrator names workers by area and role, `PickerEngineer`; this is how that reads.
 */

const ROLE = /^(.+)(Engineer|Designer)(?:-?(\d+))?$/;
/** Where a CamelCase word starts; an acronym stays whole. */
const WORD = /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g;

/** The name shown for a worker: the last segment of a nested id. */
export function workerName(id: string) {
  const last = id.slice(id.lastIndexOf('.') + 1);
  const match = ROLE.exec(last);
  if (!match) return last;
  const [, area, role, number] = match;
  return `${area!.replace(WORD, ' ')} - ${role}${number ? ` ${number}` : ''}`;
}

/** With its parents, where a nested id is told in full. */
export const workerPath = (id: string) => id.split('.').map(workerName).join(' / ');
