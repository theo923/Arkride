import DOMPurify from 'dompurify';
import katex from 'katex';
import { Marked, type Tokens } from 'marked';
import type { Mermaid } from 'mermaid';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BLOCK_LANGS } from '../shared/suggestions.ts';
import hljs from './highlight.ts';
import { isLocalLink } from './localLink.ts';
import { call, set, useStore } from './store.ts';

const escape = (text: string) => text.replace(/[&<>"]/g, char => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : '&quot;'));

// MathML needs no KaTeX stylesheet or fonts.
function math(token: Tokens.Generic) {
  const display = token.display as boolean;
  const html = katex.renderToString(token.tex as string, { displayMode: display, output: 'mathml', throwOnError: false, trust: false });
  // MathML cannot scroll by itself without clipping, so display math gets a box.
  return display ? `<span class="math-block">${html}</span>` : html;
}

/** LaTeX colour commands written in running text. */
const COLOUR = /^\\(?:(textcolor|colorbox)|fcolorbox\{([^{}\n]*)\})\{([^{}\n]*)\}\{([^{}\n]*)\}/;

/** `text` as KaTeX text mode shows it literally. */
const texText = (text: string) =>
  text.replace(/\\([$&#%_])/g, '$1').replace(/[\\$&#%_^~]/g, char => (char === '\\' ? '\\textbackslash{}' : char === '^' ? '\\textasciicircum{}' : char === '~' ? '\\textasciitilde{}' : `\\${char}`));

/** A single `$` pair stays on one line and hugs its content, so `$5 and $6` is text. */
const INLINE_MATH = /^(?:\$\$((?:\\[\s\S]|[^\\$`])+?)\$\$|\$(?!\s)((?:\\.|[^\\$\n`])+?)(?<!\s)\$(?!\d))/;
const BLOCK_MATH = /^ {0,3}\$\$((?:\\[\s\S]|[^\\$])+?)\$\$[ \t]*(?:\n|$)/;

const marked = new Marked({
  gfm: true,
  extensions: [
    {
      name: 'mathBlock',
      level: 'block',
      start: source => /\n(?= {0,3}\$\$(?:\\[\s\S]|[^\\$])+?\$\$[ \t]*(?:\n|$))/.exec(source)?.index,
      tokenizer(source) {
        const match = BLOCK_MATH.exec(source);
        if (match) return { type: 'mathBlock', raw: match[0], tex: match[1], display: true };
      },
      renderer: math,
    },
    {
      name: 'mathInline',
      level: 'inline',
      // An escaped `\$` is left to marked, which makes it a literal dollar.
      start: source => /(?<!\\)\$/.exec(source)?.index,
      tokenizer(source) {
        const match = INLINE_MATH.exec(source);
        if (match) return { type: 'mathInline', raw: match[0], tex: match[1] ?? match[2], display: match[1] !== undefined };
      },
      renderer: math,
    },
    {
      name: 'colour',
      level: 'inline',
      tokenizer(source) {
        const match = COLOUR.exec(source);
        if (!match) return;
        const [raw, command, border, colour, content] = match;
        const text = texText(content!);
        const tex = command === 'textcolor' ? `\\textcolor{${colour}}{\\text{${text}}}` : command ? `\\colorbox{${colour}}{${text}}` : `\\fcolorbox{${border}}{${colour}}{${text}}`;
        return { type: 'colour', raw, tex, display: false };
      },
      renderer: math,
    },
  ],
  renderer: {
    // A line of only bold text is how answers write headings.
    paragraph({ tokens }) {
      return tokens.length === 1 && tokens[0]!.type === 'strong' ? `<p class="lead">${this.parser.parseInline(tokens)}</p>\n` : false;
    },
    // A file on disk: the page may not load it itself, so the main process reads it once it is in the page.
    image({ href, text }) {
      if (/^(?!file:)(?:[a-z][\w+.-]+:|\/\/)/i.test(href)) return false;
      return `<img class="local-image" data-path="${escape(filePath(href))}" alt="${escape(text)}" tabindex="0" role="button">`;
    },
    code({ text, lang }) {
      const language = lang?.match(/^\S*/)![0] ?? '';
      // Arkride shows these itself.
      if (BLOCK_LANGS.has(language)) return '';
      const body = hljs.getLanguage(language) ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escape(text);
      const head = language && `<span class="lang">${escape(language)}</span>`;
      return `<pre${language === 'mermaid' ? ' class="mermaid"' : ''}>${head}<code>${body}</code></pre>`;
    },
    link({ href, title, text, tokens }) {
      const bare = href === text || href === `mailto:${text}` || href === `http://${text}`;
      const tip = title ? ` title="${escape(title)}"` : '';
      const path = escape(href);
      const url = bare ? '' : ` <span class="url">(${path})</span>`;
      const label = this.parser.parseInline(tokens);
      if (isLocalLink(href)) return `<a href="#" data-local-path="${path}"${tip}>${label}${url}</a>`;
      return `<a href="${path}"${tip}>${label}</a>${url}`;
    },
  },
});

function filePath(href: string) {
  const path = href.replace(/^file:\/\/\/?/i, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // A literal `%` in a file name.
  }
}

/** Loads the pictures under `root`; one that cannot be read gives way to its path. */
function showImages(root: HTMLElement, sessionId: string, read: Map<string, string>) {
  for (const image of root.querySelectorAll<HTMLImageElement>('img.local-image:not([src])')) {
    const path = image.dataset.path!;
    const known = read.get(path);
    if (known) image.src = known;
    else {
      window.arkride.call('readImage', sessionId, path).then(
        url => {
          read.set(path, url);
          image.src = url;
        },
        () => {
          const missing = document.createElement('span');
          missing.className = 'image-missing';
          missing.textContent = path;
          image.replaceWith(missing);
        },
      );
    }
  }
}

function enlarge(target: EventTarget) {
  // A linked picture opens its link instead.
  if (target instanceof HTMLImageElement && target.matches('.local-image[src]') && !target.closest('a')) set({ enlarged: { src: target.src, alt: target.alt } });
}

// `semantics` and `annotation` are KaTeX's wrappers; without them the TeX source would show as text.
// Forms could navigate the window and style sheets restyle the app.
const toHtml = (text: string) => DOMPurify.sanitize(marked.parse(text, { async: false }), { ADD_TAGS: ['semantics', 'annotation'], FORBID_TAGS: ['style', 'form'] });

async function loadMermaid() {
  // Imported on the first diagram only: mermaid is large and most sessions draw none.
  const { default: mermaid } = await import('mermaid');
  const style = getComputedStyle(document.documentElement);
  const colour = (name: string) => style.getPropertyValue(name).trim();
  const [bg, raised, panel, accent, fg, muted] = ['--bg', '--raised', '--panel', '--accent', '--fg', '--muted'].map(colour) as [string, string, string, string, string, string];
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: style.fontFamily,
    themeVariables: {
      darkMode: true,
      fontFamily: style.fontFamily,
      background: 'transparent',
      primaryColor: raised,
      primaryBorderColor: accent,
      primaryTextColor: fg,
      secondaryColor: panel,
      secondaryBorderColor: accent,
      secondaryTextColor: fg,
      tertiaryColor: panel,
      tertiaryBorderColor: muted,
      tertiaryTextColor: fg,
      noteBkgColor: panel,
      noteBorderColor: muted,
      noteTextColor: fg,
      lineColor: muted,
      actorLineColor: muted,
      signalColor: muted,
      textColor: fg,
      nodeTextColor: fg,
      titleColor: fg,
      // The diagram box's own colour, so a label hides the line under it.
      edgeLabelBackground: bg,
    },
  });
  return mermaid;
}

let mermaidLoading: Promise<Mermaid> | undefined;
let diagrams = 0;

/** The diagram as SVG, or null for input mermaid cannot draw. */
async function draw(source: string) {
  try {
    const mermaid = await (mermaidLoading ??= loadMermaid());
    if (!(await mermaid.parse(source, { suppressErrors: true }))) return null;
    const { svg } = await mermaid.render(`diagram-${++diagrams}`, source);
    return DOMPurify.sanitize(svg, { FORBID_TAGS: ['a', 'style'] });
  } catch {
    return null; // The fence stays as written.
  }
}

const LIVE_RENDER_MS = 200;

/** `text`, but while it is live a newer one only every `LIVE_RENDER_MS`: parsing it all on each patch is costly. */
function usePaced(text: string, live?: boolean) {
  const [held, setHeld] = useState(text);
  const latest = useRef(text);
  const timer = useRef<number>(undefined);
  latest.current = text;
  if (!live && held !== text) setHeld(text);
  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  useEffect(() => {
    if (!live) stop();
    // A timer already running takes the newest text when it fires, so the last one is never missed.
    else if (held !== text) {
      timer.current ??= window.setTimeout(() => {
        timer.current = undefined;
        setHeld(latest.current);
      }, LIVE_RENDER_MS);
    }
  }, [text, live, held]);
  useEffect(() => stop, []);
  return live ? held : text;
}

/** `live` text is still arriving, so its diagrams wait. */
export const Markdown = memo(function Markdown({ text, live }: { text: string; live?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const sessionId = useStore(state => state.sessionId);
  /** Pictures already read, so streaming text does not fetch them on every patch. */
  const read = useRef(new Map<string, string>());
  // The same object until the text changes, or React would rewrite the HTML and drop the diagrams.
  const shown = usePaced(text, live);
  const html = useMemo(() => ({ __html: toHtml(shown) }), [shown]);
  // Before paint, so a picture already read does not blink.
  useLayoutEffect(() => {
    if (sessionId) showImages(root.current!, sessionId, read.current);
  }, [html, sessionId]);
  useEffect(() => {
    if (live) return;
    let stale = false;
    for (const fence of root.current!.querySelectorAll('pre.mermaid')) {
      void draw(fence.querySelector('code')!.textContent!).then(svg => {
        if (!svg || stale) return;
        const diagram = document.createElement('div');
        diagram.className = 'diagram';
        diagram.innerHTML = svg;
        fence.replaceWith(diagram);
      });
    }
    return () => {
      stale = true;
    };
  }, [html, live]);
  return (
    <div
      className="markdown"
      ref={root}
      onClick={event => {
        const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-local-path]') : null;
        if (!link) return enlarge(event.target);
        event.preventDefault();
        if (sessionId) void call('openLocalPath', sessionId, link.dataset.localPath!).catch(() => {}); // call shows the error bar.
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') enlarge(event.target);
      }}
      dangerouslySetInnerHTML={html}
    />
  );
});
