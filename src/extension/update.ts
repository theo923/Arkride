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
