import type { Desktop } from './bridge.ts';

/**
 * Whether the extension must restart. A page load reads the panel's files afresh from its folder, but the browser
 * keeps the manifest and the service worker it started with. The build names both in `version_name`.
 */
export async function outdated(): Promise<boolean> {
  try {
    const response = await fetch('manifest.json', { cache: 'no-store' });
    return (await response.json()).version_name !== chrome.runtime.getManifest().version_name;
  } catch {
    return false; // The folder is being rebuilt or is gone; the panel works as it is.
  }
}

/** Closes the panel. A restart empties the session storage, so the pairing waits in the local one. */
export async function restart(desktop: Desktop | undefined) {
  if (desktop) await chrome.storage.local.set({ desktop });
  chrome.runtime.reload();
}

/** The pairing to resume, taken back out of the local storage after a restart. */
export async function savedDesktop(): Promise<Desktop | undefined> {
  const { desktop } = await chrome.storage.local.get('desktop');
  if (!desktop) return (await chrome.storage.session.get('desktop')).desktop as Desktop | undefined;
  await chrome.storage.session.set({ desktop });
  await chrome.storage.local.remove('desktop');
  return desktop as Desktop;
}
