import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Document, isMap, isSeq, parseDocument, type YAMLMap, YAMLSeq } from 'yaml';
import type { AdvisorEntry, AdvisorFile, AdvisorScope } from '../shared/types.ts';
import { agentDir } from './mcp.ts';
import { repoRoot } from './repoStats.ts';

/** Fields of one advisor that omp knows, apart from `name`. */
type Field = Exclude<keyof AdvisorEntry, 'was' | 'name'>;

const DEFAULTS: Pick<AdvisorEntry, Field> = {
  enabled: true,
  model: '',
  tools: null,
  reviewMode: 'turn',
  reviewInterval: 1,
  syncBacklog: '',
  scope: 'all',
  includeReasoning: true,
  maxNotesPerUpdate: null,
  instructions: '',
};

const isString = (value: unknown) => typeof value === 'string';
const isBoolean = (value: unknown) => typeof value === 'boolean';
const oneOf =
  (...values: unknown[]) =>
  (value: unknown) =>
    values.includes(value);

/** omp's own checks: an entry with one field it refuses is skipped whole. */
const VALID: Record<Field, (value: unknown) => boolean> = {
  enabled: isBoolean,
  model: isString,
  tools: value => Array.isArray(value) && value.every(isString),
  reviewMode: oneOf('turn', 'agent-end'),
  reviewInterval: value => Number.isSafeInteger(value) && (value as number) >= 1,
  syncBacklog: oneOf('off', '1', '3', '5', 'strict', 1, 3, 5),
  scope: oneOf('all', 'main', 'subagent'),
  includeReasoning: isBoolean,
  maxNotesPerUpdate: value => typeof value === 'number',
  instructions: isString,
};
const FIELDS = Object.keys(DEFAULTS) as Field[];

/** The part of omp's name for an advisor that has to be unique. */
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'advisor';

/** The files of the two scopes: the repository root's (the folder's outside one) and the agent directory's. */
export async function watchdogFiles(project: string): Promise<Record<AdvisorScope, string>> {
  return { project: watchdogFile(await repoRoot(project).catch(() => project)), user: watchdogFile(agentDir()) };
}

/** An existing `.yaml` is used when there is no `.yml`, as omp's editor does. */
export function watchdogFile(folder: string) {
  const yml = join(folder, 'WATCHDOG.yml');
  const yaml = join(folder, 'WATCHDOG.yaml');
  return !existsSync(yml) && existsSync(yaml) ? yaml : yml;
}

/** The entry as the form shows it, or why omp skips it. */
function entryOf(raw: unknown): AdvisorEntry | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'it is not a mapping';
  const value = raw as Record<string, unknown>;
  const { name } = value;
  if (typeof name !== 'string') return 'it has no name';
  const bad = FIELDS.filter(field => value[field] !== undefined && !VALID[field](value[field]));
  if (bad.length) return `invalid ${bad.join(', ')}`;
  const entry: AdvisorEntry = { was: name, name, ...DEFAULTS };
  const fields = entry as unknown as Record<Field, unknown>;
  for (const field of FIELDS) if (value[field] !== undefined) fields[field] = value[field];
  entry.syncBacklog = String(entry.syncBacklog) as AdvisorEntry['syncBacklog'];
  return entry;
}

interface Parsed {
  doc: Document;
  instructions: string;
  /** The `advisors` list's items in file order; `entry` is missing for one omp skips. */
  items: { node: unknown; entry?: AdvisorEntry }[];
  problems: string[];
}

/** Throws when the file cannot be edited without losing what is in it. */
function parse(text: string): Parsed {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(doc.errors[0]!.message);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error('The file is not a mapping');
  const data = (doc.toJS() ?? {}) as Record<string, unknown>;
  const list = doc.get('advisors', true);
  if (data.advisors !== undefined && data.advisors !== null && !isSeq(list)) throw new Error('advisors must be a list');
  const problems: string[] = [];
  const items = (isSeq(list) ? list.items : []).map((node, index) => {
    const entry = entryOf((data.advisors as unknown[])[index]);
    // An alias stands for an entry written elsewhere, which editing it here would change.
    if (typeof entry !== 'string' && isMap(node)) return { node, entry };
    const name = (data.advisors as { name?: unknown }[])[index]?.name;
    const label = typeof name === 'string' && name.trim() ? `"${name}"` : `#${index + 1}`;
    problems.push(`Advisor ${label} is skipped: ${typeof entry === 'string' ? entry : 'it is a YAML alias'}`);
    return { node };
  });
  if (data.instructions !== undefined && typeof data.instructions !== 'string') problems.push('instructions must be a string, so it is ignored');
  return { doc, instructions: typeof data.instructions === 'string' ? data.instructions : '', items, problems };
}

export function readAdvisorFile(scope: AdvisorScope, path: string): AdvisorFile {
  const file: AdvisorFile = { scope, path, exists: existsSync(path), instructions: '', advisors: [], problems: [], readable: true };
  if (!file.exists) return file;
  try {
    const { instructions, items, problems } = parse(readFileSync(path, 'utf8'));
    return { ...file, instructions, advisors: items.flatMap(item => item.entry ?? []), problems };
  } catch (error) {
    return { ...file, readable: false, problems: [(error as Error).message] };
  }
}

function validate(advisors: AdvisorEntry[]) {
  const names = new Set<string>();
  for (const { name, reviewInterval, maxNotesPerUpdate } of advisors) {
    if (!name.trim()) throw new Error('Every advisor needs a name');
    if (names.has(slug(name))) throw new Error(`Two advisors are called ${name}`);
    names.add(slug(name));
    if (!VALID.reviewInterval(reviewInterval)) throw new Error(`${name}: the review interval must be a whole number of at least 1`);
    if (maxNotesPerUpdate !== null && !(Number.isInteger(maxNotesPerUpdate) && maxNotesPerUpdate >= 1 && maxNotesPerUpdate <= 32)) {
      throw new Error(`${name}: notes per update must be a whole number from 1 to 32`);
    }
  }
}

/** Writes what differs from `before`; a default is only written over a value already there. */
function apply(doc: Document, node: YAMLMap, before: AdvisorEntry | undefined, after: AdvisorEntry) {
  if (before?.name !== after.name) node.set('name', after.name);
  for (const field of FIELDS) {
    const value = after[field];
    if (isDeepStrictEqual(value, (before ?? DEFAULTS)[field])) continue;
    // Omitting these is how they are left to omp; written out empty they would be refused or mean something else.
    if (value === '' || value === null) node.delete(field);
    else if (field === 'tools') node.set(field, doc.createNode(value, { flow: true }));
    else node.set(field, field === 'syncBacklog' && /^\d$/.test(value as string) ? Number(value) : value);
  }
}

/** Saves the form over the file, keeping comments, fields Arkride does not know and the entries omp skips. */
export function saveAdvisorFile(path: string, { scope, instructions, advisors }: Pick<AdvisorFile, 'scope' | 'instructions' | 'advisors'>): AdvisorFile {
  validate(advisors);
  let parsed: Parsed;
  try {
    parsed = parse(existsSync(path) ? readFileSync(path, 'utf8') : '');
  } catch (error) {
    throw new Error(`${path} could not be read: ${(error as Error).message}`);
  }
  const { doc, items } = parsed;
  if (instructions !== parsed.instructions) {
    if (instructions) doc.set('instructions', instructions);
    else doc.delete('instructions');
  }

  const unclaimed = new Set(items.filter(item => item.entry));
  const next: unknown[] = advisors.map(advisor => {
    const found = [...unclaimed].find(item => item.entry!.name === advisor.was);
    if (found) unclaimed.delete(found);
    const node = (found?.node ?? doc.createNode({})) as YAMLMap;
    if (!found) node.flow = false;
    apply(doc, node, found?.entry, advisor);
    return node;
  });
  // Skipped entries stay where they were.
  items.forEach((item, index) => {
    if (!item.entry) next.splice(index, 0, item.node);
  });
  const list = doc.get('advisors', true);
  if (isSeq(list)) {
    list.items = next;
    if (next.length) list.flow = false;
  } else if (next.length) {
    const created = new YAMLSeq(doc.schema);
    created.items = next;
    doc.set('advisors', created);
  }

  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.new`;
  writeFileSync(temporary, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
  renameSync(temporary, path);
  return readAdvisorFile(scope, path);
}
