// How a line of a command's output is coloured. Matched by the shape diagnostics have, not by words, so a file name
// or a variable that says "error" stays plain.

export type Tone = 'bad' | 'warn' | 'ok' | 'quiet';

const TONES: [Tone, RegExp[]][] = [
  // npm's echo of the script it runs.
  ['quiet', [/^> /]],
  [
    'bad',
    [
      /(?:^\s*|:\s+)(?:[Ee]rror|ERROR|[Ff]atal(?: error)?|FATAL)(?:\[\w+\])?:/,
      /^\s*\[error\]/i,
      /\berror TS\d+\b/,
      /\b[A-Z]\w*Error(?: \[\w+\])?:/,
      /^\s*npm (?:error\b|ERR!)/,
      /^\s*\d+:\d+\s+error\s/,
      /^\s*(?:[✘✗✖×]|not ok\b|FAIL(?:ED)?\b)/,
      /\b[1-9]\d*\s+(?:errors?|failed|failures?|failing)(?![\w-])/i,
      /^\s*(?:[ℹ#]\s*)?fail [1-9]\d*\s*$/,
    ],
  ],
  [
    'warn',
    [
      // `warning:`, `warning TS1:` and `warning rule(name):`.
      /(?:^\s*|:\s+)warn(?:ing)?(?:\[[\w-]+\])?(?::|\s+[\w@/.-]*(?:\(|\d:))/i,
      /^\s*(?:\[warn(?:ing)?\]|npm warn\b|WARN(?:ING)?\b|⚠)/i,
      /\b[A-Z]\w*Warning:/,
      /^\s*\d+:\d+\s+warning\s/,
      /\b[1-9]\d*\s+warnings?(?![\w-])/i,
    ],
  ],
  [
    'ok',
    [
      /^\s*(?:[✓✔]|ok \d+\b)/,
      /\b0\s+(?:errors|failed|failures|problems)(?![\w-])/i,
      /\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)(?![\w-])/i,
      /^\s*(?:[ℹ#]\s*)?pass [1-9]\d*\s*$/,
      /All matched files use Prettier code style!/,
    ],
  ],
];

export function lineTone(line: string): Tone | undefined {
  return TONES.find(([, shapes]) => shapes.some(shape => shape.test(line)))?.[0];
}
