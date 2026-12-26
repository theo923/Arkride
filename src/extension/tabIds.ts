/** Chrome reuses tab numbers after a restart. Keep the offset across worker sleeps, not browser sessions. */
let offset = 0;
export async function initTabIds() {
  const { tabOffset } = await chrome.storage.session.get('tabOffset');
  if (typeof tabOffset === 'number') offset = tabOffset;
  else {
    offset = Number.parseInt(crypto.randomUUID().replaceAll('-', '').slice(-13), 16) + 2 ** 31;
    await chrome.storage.session.set({ tabOffset: offset });
  }
}
export const publicId = (tabId: number) => offset + tabId;
export function localId(id: number) {
  const tab = id - offset;
  if (!Number.isSafeInteger(tab) || tab < 0 || tab >= 2 ** 31) throw new Error('This tab belongs to a different browser session. Attach it again.');
  return tab;
}
