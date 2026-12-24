/** Classify before the browser resolves a relative href against the renderer's URL. */
export function isLocalLink(href: string) {
  if (!href || /^[\s?#]|[\0\r\n\t]|^[/\\]{2}/.test(href)) return false;
  if (/^(?:[a-z]:[/\\]|file:\/\/\/)/i.test(href)) return true;
  return !/^[a-z][a-z\d+.-]*:/i.test(href);
}
