import { Marked, type Tokens } from 'marked';

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : '&quot;'));

/** Keep drive letters and network shares, including //host/share. */
export function imagePath(href: string): string | undefined {
  if (!href || /^\s|[\0\r\n\t]/.test(href)) return;
  let path = href;
  if (/^file:/i.test(href)) {
    const url = URL.parse(href);
    if (!url) return;
    path = url.host ? `//${url.host}${url.pathname}` : url.pathname.replace(/^\/(?=[a-z]:\/)/i, '');
  } else if (!/^[a-z]:[/\\]/i.test(href) && /^[a-z][\w+.-]*:/i.test(href)) return;
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // A literal `%` in a file name.
  }
}

export const imageRenderer = {
  image({ href, text }: Tokens.Image): string | false {
    const path = imagePath(href);
    if (!path) return false;
    return `<img class="local-image" data-path="${escapeHtml(path)}" alt="${escapeHtml(text)}" tabindex="0" role="button">`;
  },
};

const markdown = new Marked({ gfm: true });

export function replyImagePaths(text: string): string[] {
  if (!text.includes('![')) return [];
  const paths = new Set<string>();
  markdown.walkTokens(markdown.lexer(text), token => {
    if (token.type !== 'image') return;
    const path = imagePath(token.href);
    if (path) paths.add(path);
  });
  return [...paths];
}

/** FNV-1a over the full reply, so reusing a screenshot path in another reply is safe. */
export function replyKey(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}
