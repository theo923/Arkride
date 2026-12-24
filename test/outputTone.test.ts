import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineTone, type Tone } from '../src/renderer/outputTone.ts';

const cases: [Tone | undefined, string[]][] = [
  [
    'bad',
    [
      'error: pathspec did not match',
      'fatal: not a git repository',
      "src/a.ts(3,1): error TS2304: Cannot find name 'x'.",
      'a.c:3:5: fatal error: x.h: No such file',
      'TypeError: Cannot read properties of undefined',
      'AssertionError [ERR_ASSERTION]: values differ',
      'npm error code ENOENT',
      '  ✖ 3 problems',
      'not ok 2 - reads the block',
      'FAIL test/a.test.ts',
      'Found 2 warnings and 1 error.',
      '3 passed, 1 failed',
      'ℹ fail 2',
    ],
  ],
  [
    'warn',
    [
      'src/renderer/Settings.tsx:367:10: warning react-hooks(exhaustive-deps): React Hook useEffect has a missing dependency',
      'npm warn deprecated glob@7',
      '⚠ experimental',
      '(node:12) ExperimentalWarning: SQLite is experimental',
      '[warn] Code style issues found in the above file.',
      'Found 2 warnings and 0 errors.',
    ],
  ],
  ['ok', ['✓ built in 2s', 'ok 1 - frames survive', 'Found 0 warnings and 0 errors.', '12 passed', 'ℹ pass 12', 'All matched files use Prettier code style!']],
  ['quiet', ['> arkride@0.1.0 check', '> tsc --noEmit']],
  [undefined, ['src/error.ts', 'handleError(x)', 'ℹ fail 0', 'fail 0', 'const warning = 1;', 'onError: retry', 'ℹ pass 0', 'docs/warnings.md', '']],
];

test('a line is toned by the shape of a diagnostic, not by its words', () => {
  for (const [tone, lines] of cases) for (const line of lines) assert.equal(lineTone(line), tone, line);
});
