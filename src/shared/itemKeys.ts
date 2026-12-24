import type { Item } from './types.ts';

/** FNV-1a. */
function hash(text: string) {
  let value = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) value = Math.imul(value ^ text.charCodeAt(at), 0x01000193);
  return (value >>> 0).toString(36);
}

/** Names each item so that the transcript read back from disk, which lacks the live-only notices, names it alike. */
export function itemKeys(items: Item[]) {
  const seen = new Map<string, number>();
  return items.map(item => {
    if (item.kind === 'tool') return `tool:${item.callId}`;
    // The start of a text is settled while its end still streams. A rule's wording can differ between the two.
    const key = `${item.kind}:${hash(item.kind === 'rule' || item.kind === 'skill' ? item.name : item.text.slice(0, 32))}`;
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return count ? `${key}:${count}` : key;
  });
}
