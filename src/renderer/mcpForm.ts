import type { McpScope, McpServer, McpServerInput, McpTransport } from '../shared/types.ts';

const lines = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

/** Only key names come back from omp. A checked name keeps its value unless a new line replaces it. */
function secrets(keep: FormDataEntryValue[], text: string) {
  const entries = new Map<string, string | null>();
  for (const key of keep) entries.set(String(key), null);
  for (const line of lines(text)) {
    const at = line.indexOf('=');
    if (at < 1) throw new Error('Write each variable or header as KEY=VALUE, one per line.');
    const key = line.slice(0, at).trim();
    if (entries.get(key) != null) throw new Error('Enter each variable or header only once.');
    entries.set(key, line.slice(at + 1));
  }
  return Object.fromEntries(entries);
}

export function serverInput(form: FormData, transport: McpTransport, original?: McpServer): McpServerInput {
  const field = (key: string) => String(form.get(key) ?? '');
  const name = original?.name ?? field('name').trim();
  const scope = original?.scope ?? (field('scope') as McpScope);
  if (!name) throw new Error('Enter a server name.');
  if (transport !== 'stdio') {
    const url = field('url').trim();
    if (!url) throw new Error('Enter a server URL.');
    return { name, scope, transport, url, headers: secrets(form.getAll('keepHeaders'), field('headers')) };
  }
  const command = field('command').trim();
  if (!command) throw new Error('Enter a command.');
  // Existing arguments can contain whitespace, blank strings or even line breaks.
  const text = field('args');
  const args = text === original?.args?.join('\n').replaceAll('\r\n', '\n') ? original.args : lines(text);
  return { name, scope, transport, command, args, cwd: field('cwd').trim(), env: secrets(form.getAll('keepEnv'), field('env')) };
}
