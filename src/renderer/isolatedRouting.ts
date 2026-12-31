import { isolatedCommand } from '../shared/commands.ts';
import type { IsolatedProvider } from '../shared/isolated.ts';

/** Reserve configured aliases across projects, even where the named provider cannot run. */
export function isolatedRoute(text: string, profiles: IsolatedProvider[] | undefined, projectId: string) {
  const queue = /^\/queue[\s:]+/i.exec(text);
  const message = queue ? text.slice(queue[0].length) : text;
  const word = /^\/([^\s:]+)/.exec(message)?.[1]?.toLowerCase();
  if (!word) return;
  const profile = profiles?.find(entry => entry.alias?.toLowerCase() === word);
  if (!profile && !isolatedCommand.test(message)) return;
  if (queue) return { error: "/isolated can't be queued" };
  if (!profiles?.some(entry => entry.projectId === projectId) || (profile && profile.projectId !== projectId)) return { error: 'No matching isolated provider is approved for this project.' };
  if (!profile) return { text: message };
  const task = message.slice(word.length + 1).replace(/^[\s:]+/, '');
  return { text: `/isolated:${profile.id} ${task}` };
}
