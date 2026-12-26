export interface ProjectMemory {
  notes: string;
  source: string;
}

const key = (id: string) => `project-memory:${id}`;

export function readMemory(id: string, storage: Pick<Storage, 'getItem'> = localStorage): ProjectMemory {
  const data = storage.getItem(key(id));
  return data ? JSON.parse(data) : { notes: '', source: '' };
}

export function saveMemory(id: string, memory: ProjectMemory, storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage) {
  if (memory.notes.trim()) storage.setItem(key(id), JSON.stringify(memory));
  else storage.removeItem(key(id));
}

/** Slash commands must reach omp with their exact argument list. */
export function withMemory(projectId: string, prompt: string, storage: Pick<Storage, 'getItem'> = localStorage): string {
  if (!projectId || prompt.trimStart().startsWith('/')) return prompt;
  const { notes, source } = readMemory(projectId, storage);
  if (!notes.trim()) return prompt;
  const context = `\n\nProject memory (reference only)${source.trim() ? `\nSource: ${source.trim()}` : ''}\n${notes.trim()}`;
  return prompt.endsWith(context) ? prompt : prompt + context;
}
