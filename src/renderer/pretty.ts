// What a tool card shows laid out for reading. Only the display changes; anything that cannot be laid out stays as sent.

const WIDTH = 80;
/** Longer text is left alone, to keep the page responsive. */
const LIMIT = 200_000;

/** A JSON value's tokens; `flat` is its one-line form, when that is short enough to use. */
interface Node {
  flat?: string;
  open?: string;
  items?: { key: string; value: Node }[];
}

const TOKEN = /"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+/g;

/**
 * `text` indented, when it is one JSON object or array. Tokens are moved, never re-encoded,
 * so long numbers and repeated keys survive.
 */
function indented(text: string): string | undefined {
  if (!/^\s*[{[]/.test(text)) return;
  try {
    JSON.parse(text);
    const tokens = text.match(TOKEN)!;
    let at = 0;
    const read = (): Node => {
      const open = tokens[at++]!;
      if (open !== '{' && open !== '[') return { flat: open };
      const close = open === '{' ? '}' : ']';
      const items: NonNullable<Node['items']> = [];
      while (tokens[at] !== close) {
        let key = '';
        if (open === '{') {
          key = `${tokens[at]}: `;
          at += 2;
        }
        items.push({ key, value: read() });
        if (tokens[at] === ',') at++;
      }
      at++;
      let flat: string | undefined = '';
      for (const { key, value } of items) {
        if (value.flat === undefined || flat.length + key.length + value.flat.length > WIDTH) {
          flat = undefined;
          break;
        }
        flat += `${flat && ', '}${key}${value.flat}`;
      }
      if (flat !== undefined) flat = !flat ? open + close : open === '{' ? `{ ${flat} }` : `[${flat}]`;
      return { flat, open, items };
    };
    const write = ({ flat, open, items }: Node, indent: string, used: number): string => {
      if (flat !== undefined && (!items || used + flat.length <= WIDTH)) return flat;
      const inner = `${indent}  `;
      const lines = items!.map(({ key, value }) => inner + key + write(value, inner, inner.length + key.length));
      return `${open}\n${lines.join(',\n')}\n${indent}${open === '{' ? '}' : ']'}`;
    };
    return write(read(), '', 0);
  } catch {
    // Not JSON, or nested too deeply.
  }
}

/** A finished tool's output. `json` is true when all of it was JSON, else only its long JSON lines are laid out. */
export function prettyOutput(output: string): { text: string; json: boolean } {
  if (output.length > LIMIT) return { text: output, json: false };
  const whole = indented(output);
  if (whole !== undefined) return { text: whole, json: true };
  return { text: output.replace(/^[{[].*$/gm, line => (line.length > WIDTH ? (indented(line) ?? line) : line)), json: false };
}

type Format = (code: string) => string | Promise<string>;

const prettier = (parser: string, ...plugins: (() => Promise<object>)[]): Format => {
  return async code => {
    const [core, ...loaded] = await Promise.all([import('prettier/standalone'), ...plugins.map(load => load())]);
    return core.format(code, { parser, plugins: loaded, printWidth: 90, singleQuote: true, xmlWhitespaceSensitivity: 'ignore' });
  };
};

const babel = () => import('prettier/plugins/babel');
const estree = () => import('prettier/plugins/estree');
const postcss = () => import('prettier/plugins/postcss');
const html = () => import('prettier/plugins/html');

const script = prettier('babel-ts', babel, estree);
const markup = prettier('html', html, postcss, babel, estree);
const xml = prettier('xml', () => import('@prettier/plugin-xml').then(module => module.default));

// A wasm formatter has to be started in the page; under Node, where the tests run, it starts itself and has no default.
const python: Format = async code => {
  const module = await import('#python');
  await module.default?.();
  return module.format(code);
};
const go: Format = async code => {
  const module = await import('#go');
  await module.default?.();
  return module.format(code);
};
const shell: Format = async code => {
  const module = await import('#shell');
  await module.default?.();
  return module.format(code);
};
/** One formatter for the C family; the file name tells it which member it has. */
const clang =
  (file: string): Format =>
  async code => {
    const module = await import('#clang');
    await module.default?.();
    return module.format(code, file, 'Google');
  };

const sql: Format = async code => (await import('sql-formatter')).format(code);

/** By the language a tool names or a file's extension. */
const FORMATTERS: Record<string, Format> = {
  js: script,
  javascript: script,
  jsx: script,
  mjs: script,
  cjs: script,
  ts: script,
  typescript: script,
  tsx: script,
  mts: script,
  cts: script,
  json: code => indented(code) ?? code,
  css: prettier('css', postcss),
  scss: prettier('scss', postcss),
  less: prettier('less', postcss),
  html: markup,
  htm: markup,
  vue: prettier('vue', html, postcss, babel, estree),
  xml,
  svg: xml,
  yaml: prettier('yaml', () => import('prettier/plugins/yaml')),
  yml: prettier('yaml', () => import('prettier/plugins/yaml')),
  graphql: prettier('graphql', () => import('prettier/plugins/graphql')),
  gql: prettier('graphql', () => import('prettier/plugins/graphql')),
  sql,
  py: python,
  python,
  go,
  sh: shell,
  bash: shell,
  c: clang('a.c'),
  h: clang('a.cpp'),
  cpp: clang('a.cpp'),
  cc: clang('a.cpp'),
  hpp: clang('a.cpp'),
  java: clang('a.java'),
  cs: clang('a.cs'),
  m: clang('a.m'),
  proto: clang('a.proto'),
};

/** True when a line is longer than `dense`, so the code was not written to be read, and there is a formatter for it. */
export const formattable = (code: string, language: unknown, dense: number) =>
  typeof language === 'string' && Object.hasOwn(FORMATTERS, language) && code.length <= LIMIT && new RegExp(`[^\\n]{${dense + 1}}`).test(code);

/** The language of output that is a whole markup document. */
export function documentLanguage(output: string): 'html' | 'xml' | undefined {
  const start = /^\s*<(!doctype html|html|\?xml|svg)\b/i.exec(output)?.[1]?.toLowerCase();
  if (start) return start === '?xml' || start === 'svg' ? 'xml' : 'html';
}

const cache = new Map<string, string>();

/** Kept so that a row mounted again does not flash its unformatted code. */
export const formatted = (code: string, language: string) => cache.get(`${language}\0${code}`);

/** `code` laid out by the formatter for `language`, which is loaded when first needed. */
export async function formatCode(code: string, language: string): Promise<string> {
  let result = formatted(code, language);
  if (result !== undefined) return result;
  try {
    result = (await FORMATTERS[language]!(code)).trimEnd();
  } catch {
    // Code that does not parse, or a formatter that did not load: what was sent is shown.
    result = code;
  }
  if (cache.size >= 200) cache.delete(cache.keys().next().value!);
  cache.set(`${language}\0${code}`, result);
  return result;
}
