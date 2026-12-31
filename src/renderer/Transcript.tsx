import { createContext, Fragment, memo, type ReactNode, type UIEvent, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { AgentMeta, Item } from '../shared/types.ts';
import { itemKeys } from '../shared/itemKeys.ts';
import { type Anchor, anchors, boxes, remember, useKept } from './chatMemory.ts';
import hljs from './highlight.ts';
import { documentLanguage, formatCode, formattable, formatted, prettyOutput } from './pretty.ts';
import { Icon, StatusGlyph } from './Icon.tsx';
import { Markdown } from './Markdown.tsx';
import { Quiet } from './Quiet.tsx';
import { RuleCallout } from './RuleCallout.tsx';
import { dotStatus, formatCost, formatDuration, formatElapsed, formatTokens, showWorker, STATUS_LABEL, useNow } from './store.ts';
import { workerName, workerPath } from './workerName.ts';
import { lineTone } from './outputTone.ts';
import { initialStart, shows, transcriptStart } from './transcriptRange.ts';
import { browserStep } from './browserStep.ts';
import './browserSteps.css';

type ToolItem = Extract<Item, { kind: 'tool' }>;

/** The argument that says most about a call. */
function headline(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const fields = args as Record<string, unknown>;
  for (const key of ['command', 'path', 'pattern', 'query', 'url', 'task', 'title', 'input', 'code', 'html', 'name']) {
    const value = fields[key];
    if (typeof value === 'string' && value) return value.trim().split('\n', 1)[0]!;
  }
  return '';
}

function Arguments({ args }: { args: unknown }) {
  if (!args || typeof args !== 'object') return null;
  const fields = Object.entries(args).filter(([key]) => key !== 'i');
  return (
    <dl className="args">
      {fields.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The file an edit changes: its `path`, or the files its patch names. */
function editedFiles(args: unknown): string {
  const { path, input } = (args ?? {}) as { path?: unknown; input?: unknown };
  if (typeof path === 'string' && path) return path;
  if (typeof input !== 'string') return '';
  const paths = new Set(Array.from(input.matchAll(/^(?:@@:open|\*\*\* (?:Add|Update|Delete) File:) +(.+?)\s*$/gm), match => match[1]!));
  const [first = ''] = paths;
  return paths.size > 1 ? `${first} +${paths.size - 1} more` : first;
}

const TOOL_STATUS = { running: 'Running', done: 'Done', error: 'Failed', pending: 'Needs approval' };

const DONE_GLYPHS: Record<string, string> = { edit: '✎', write: '✎', grep: '🔍', glob: '🔍', todo: '☑', web_search: '⌕' };

function toolGlyph({ name, status, idle }: ToolItem) {
  if (status === 'running') return name === 'task' ? '⇶' : '⏳';
  if (status === 'pending') return '?';
  if (status === 'error') return '✘';
  if (idle) return '▲';
  return DONE_GLYPHS[name] ?? '✓';
}

/** `web_search` as omp titles it: `Web Search`. */
const toolTitle = (name: string) =>
  name
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** When each running call was first seen, so the count survives the row being remounted. */
const runningSince = new Map<string, number>();

function Elapsed({ callId }: { callId: string }) {
  const [since] = useState(() => {
    const known = runningSince.get(callId);
    if (known) return known;
    const now = Date.now();
    runningSince.set(callId, now);
    return now;
  });
  const ms = useNow(true) - since;
  if (ms < 1000) return null;
  return <span>⏱ {formatElapsed(ms)}</span>;
}

function Facts({ item }: { item: ToolItem }) {
  const { diff, found, ms, exitCode, status, callId } = item;
  return (
    <span className="tool-facts">
      {diff && (
        <span>
          <span className="added">+{diff.match(/^\+/gm)?.length ?? 0}</span>/<span className="removed">-{diff.match(/^-/gm)?.length ?? 0}</span>
        </span>
      )}
      {found && (
        <span>
          {found.matches} {found.matches === 1 ? 'match' : 'matches'} · {found.files} {found.files === 1 ? 'file' : 'files'}
        </span>
      )}
      {status === 'running' ? <Elapsed callId={callId} /> : ms !== undefined && <span>⏱ {formatDuration(ms)}</span>}
      {!!exitCode && <span className="removed">✘ {exitCode}</span>}
    </span>
  );
}

/** omp's diff text: a sign, the line number and `|` before each line. */
function Diff({ diff }: { diff: string }) {
  return (
    <div className="diff">
      {diff.split('\n').map((line, index) => {
        const [, sign, number, text] = /^([ +-])\s*(\d+)\|(.*)$/.exec(line) ?? ['', ' ', '', line];
        return (
          <div key={index} data-change={sign}>
            <span className="gutter">{number}</span>
            {sign} {text}
          </div>
        );
      })}
    </div>
  );
}

/** The first item in view of a transcript, whose children are the items `keys` names. */
function anchorOf(element: Element, keys: string[]): Anchor {
  const top = element.getBoundingClientRect().top;
  const children = element.firstElementChild!.children;
  let index = 0;
  for (let end = keys.length - 1; index < end;) {
    const middle = (index + end) >> 1;
    if (children[middle]!.getBoundingClientRect().bottom > top) end = middle;
    else index = middle + 1;
  }
  // A notice may be gone when the transcript is read back from disk.
  while (index < keys.length - 1 && keys[index]!.startsWith('notice:')) index++;
  return { key: keys[index]!, offset: children[index]!.getBoundingClientRect().top - top };
}

const atEnd = (element: Element) => element.scrollHeight - element.scrollTop - element.clientHeight < 40;

/** What shows that the user is about to move the box. */
const INPUTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;

/** Puts a box back where it was left. */
interface Restore {
  /** True once there is nothing more to do; else it is called again as heights change. */
  put: () => boolean;
  done?: () => void;
}

/** What `useFollow` keeps of a box between its mounts. */
interface Place {
  key: string;
  /** Notes where the box was left. */
  note: (element: Element, following: boolean) => void;
  /** `end` for one to follow; undefined when nothing is kept. */
  find: (element: HTMLElement) => Restore | 'end' | undefined;
}

/** Hold a row as newly mounted neighbours trade their estimated heights for real ones. */
function holdRow(element: HTMLElement, target: HTMLElement, offset?: number): Restore {
  target.style.contentVisibility = 'visible';
  return {
    put: () => {
      const top = offset ?? (element.clientHeight - target.getBoundingClientRect().height) / 2;
      element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - top;
      return false;
    },
    done: () => (target.style.contentVisibility = ''),
  };
}

/** A transcript is kept by item, as heights off screen are only estimates. */
function transcriptPlace(memory: string, keys: string[]): Place {
  return {
    key: memory,
    note: (element, following) => remember(anchors, memory, following || !keys.length ? undefined : anchorOf(element, keys)),
    find: element => {
      const anchor = anchors.get(memory);
      // Gone if the transcript got shorter meanwhile; then it follows the end.
      const target = anchor && (element.firstElementChild!.children[keys.indexOf(anchor.key)] as HTMLElement | undefined);
      if (target) return holdRow(element, target, anchor.offset);
    },
  };
}

/** A box inside a transcript; `initially` is whether it follows its end when nothing is kept. */
function boxPlace(key: string, initially: boolean): Place {
  return {
    key,
    note: (element, following) => remember(boxes, key, following ? 'end' : element.scrollTop > 0 || initially ? element.scrollTop : undefined),
    find: element => {
      const top = boxes.get(key);
      if (top === undefined || top === 'end') return top;
      return {
        put: () => {
          element.scrollTop = top;
          return Math.abs(element.scrollTop - top) < 1;
        },
      };
    },
  };
}

/**
 * Follows the end of a scrolling box while `initially` or the user keeps it there. Its first child is what grows.
 * With a `place`, the box comes back as it was left.
 */
function useFollow(initially: boolean, place: Place, setAway?: (away: boolean) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(initially);
  /** Set while the kept place is put back, until it is there or the user takes over: scrolls are then not the user's. */
  const restoring = useRef<Restore>(null);
  const adjusted = useRef<number | null>(null);
  const latest = useRef(place);
  latest.current = place;
  const cancelRestore = useCallback(() => {
    restoring.current?.done?.();
    restoring.current = null;
    adjusted.current = null;
  }, []);
  const note = useCallback(
    (element: HTMLElement, following: boolean) => {
      pinned.current = following;
      setAway?.(!following);
      latest.current.note(element, following);
    },
    [setAway],
  );
  const scrollToEnd = useCallback(
    (element: HTMLElement) => {
      element.scrollTop = element.scrollHeight;
      // A transcript's estimated row heights can change before this scroll event arrives.
      if (setAway) adjusted.current = element.scrollTop;
    },
    [setAway],
  );
  const newest = () => {
    const element = ref.current!;
    cancelRestore();
    scrollToEnd(element);
    note(element, true);
  };
  const hold = useCallback(
    (target: HTMLElement, offset?: number) => {
      const element = ref.current!;
      cancelRestore();
      restoring.current = holdRow(element, target, offset);
      restoring.current.put();
      adjusted.current = element.scrollTop;
      note(element, atEnd(element));
    },
    [cancelRestore, note],
  );
  useLayoutEffect(() => {
    const element = ref.current!;
    const found = latest.current.find(element);
    if (found === 'end') pinned.current = true;
    else if (found) {
      pinned.current = false;
      restoring.current = found;
    }
    const finish = () => {
      if (!restoring.current) return;
      cancelRestore();
      pinned.current = atEnd(element);
    };
    for (const type of INPUTS) element.addEventListener(type, finish, { passive: true });
    // Heights settle over several frames, so the place is put back after each change.
    const observer = new ResizeObserver(() => {
      if (restoring.current) {
        if (restoring.current.put()) finish();
        else adjusted.current = element.scrollTop;
      } else if (pinned.current) scrollToEnd(element);
      setAway?.(!atEnd(element));
    });
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => {
      observer.disconnect();
      for (const type of INPUTS) element.removeEventListener(type, finish);
      // Content can move under the reader without a scroll, so look once more on the way out.
      if (!restoring.current) latest.current.note(element, pinned.current);
      restoring.current = null;
    };
  }, [place.key, cancelRestore, scrollToEnd, setAway]);
  const onScroll = ({ currentTarget: element }: UIEvent<HTMLDivElement>) => {
    if (adjusted.current === element.scrollTop) return;
    cancelRestore();
    note(element, atEnd(element));
  };
  return { scroll: { ref, onScroll }, hold, newest };
}

/** A box that comes back scrolled as it was left, and does not follow its end. */
export function useKeptTop(key: string) {
  const ref = useCallback(
    (element: HTMLElement | null) => {
      const top = boxes.get(key);
      if (element && typeof top === 'number') element.scrollTop = top;
    },
    [key],
  );
  return { ref, onScroll: ({ currentTarget }: UIEvent<HTMLElement>) => remember(boxes, key, currentTarget.scrollTop || undefined) };
}

/** The kept key of the card or thinking block the boxes are in. */
const BoxOwner = createContext('');

/** `slot` tells the boxes of one owner apart. */
function LiveBox({ live, slot, className = 'live-box', children }: { live: boolean; slot: string; className?: string; children: ReactNode }) {
  const { scroll: follow } = useFollow(live, boxPlace(`${useContext(BoxOwner)}:${slot}`, live));
  return (
    <div className={className} {...follow}>
      <div>{children}</div>
    </div>
  );
}

const LIVE_LINES = 200;

/** `text` without a final newline; while it is live only its last lines, to keep the page light. */
function shownLines(text: string, live: boolean) {
  const end = text.endsWith('\n') ? text.length - 1 : text.length;
  let cut = live ? end : -1;
  for (let line = 0; line < LIVE_LINES && cut >= 0; line++) cut = cut === 0 ? -1 : text.lastIndexOf('\n', cut - 1);
  let hidden = 0;
  if (cut >= 0) for (let at = text.indexOf('\n'); at >= 0 && at <= cut; at = text.indexOf('\n', at + 1)) hidden++;
  return { hidden, text: text.slice(cut + 1, end) };
}

function Earlier({ hidden }: { hidden: number }) {
  if (!hidden) return null;
  return (
    <div className="faint">
      … ({hidden} earlier lines, showing {LIVE_LINES} of {hidden + LIVE_LINES})
    </div>
  );
}

function Tail({ text, live }: { text: string; live: boolean }) {
  const pretty = useMemo(() => (live ? { text, json: false } : prettyOutput(text)), [text, live]);
  const shown = shownLines(pretty.text, live);
  const html = useMemo(() => (pretty.json ? markupHtml(shown.text, 'json') : null), [pretty.json, shown.text]);
  return (
    <>
      <Earlier hidden={shown.hidden} />
      {html ? <pre dangerouslySetInnerHTML={html} /> : <pre>{shown.text}</pre>}
    </>
  );
}

const markupHtml = (text: string, language: string) => ({ __html: hljs.highlight(text, { language, ignoreIllegals: true }).value });

/** A file's text with line numbers, highlighted when `path` names a known language. */
function Code({ text, live, path, first = 1 }: { text: string; live: boolean; path?: string; first?: number }) {
  const shown = shownLines(text, live);
  const html = useMemo(() => {
    // A read's path may end in a selector, as in `a.ts:10-20`.
    const language = path && /\.(\w+)(?::[^\\/]*)?$/.exec(path)?.[1];
    return language && hljs.getLanguage(language) ? { __html: hljs.highlight(shown.text, { language, ignoreIllegals: true }).value } : null;
  }, [shown.text, path]);
  const start = first + shown.hidden;
  let numbers = `${start}`;
  for (let at = shown.text.indexOf('\n'), line = start + 1; at >= 0; at = shown.text.indexOf('\n', at + 1)) numbers += `\n${line++}`;
  return (
    <>
      <Earlier hidden={shown.hidden} />
      <div className="code">
        <pre className="numbers">{numbers}</pre>
        {html ? <pre dangerouslySetInnerHTML={html} /> : <pre>{shown.text}</pre>}
      </div>
    </>
  );
}

/** The text an edit is writing: its patch, or the old and new text of its replacements. */
function patchText(args: Record<string, unknown>) {
  if (typeof args.input === 'string') return args.input;
  const edits = (Array.isArray(args.edits) ? args.edits : [args]) as Record<string, unknown>[];
  return edits
    .flatMap(edit => [edit.old_text ?? edit.oldText, edit.new_text ?? edit.newText])
    .filter(text => typeof text === 'string')
    .join('\n');
}

type Step = NonNullable<ToolItem['steps']>[number];

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" };

/** The command as highlighted runs of text, to be cut again at step and line borders. */
function bashTokens(command: string) {
  const tokens: { text: string; className: string }[] = [];
  const classes: string[] = [];
  const html = hljs.highlight(command, { language: 'bash', ignoreIllegals: true }).value;
  for (const [, opened, text] of html.matchAll(/<span class="([^"]*)">|<\/span>|([^<]+)/g)) {
    if (opened !== undefined) classes.push(opened);
    else if (text === undefined) classes.pop();
    else tokens.push({ text: text.replace(/&(?:amp|lt|gt|quot|#x27);/g, entity => ENTITIES[entity]!), className: classes.join(' ') });
  }
  return tokens;
}

interface Line {
  /** `ended` holds the steps whose text ends with the piece, so each note follows its own command. */
  pieces: { text: string; className: string; step?: Step; first: boolean; ended?: Step[] }[];
  running: boolean;
}

/** `steps` index the command in UTF-16 units, as strings do here. */
function commandLines(command: string, steps: Step[]) {
  const borders = steps.flatMap(step => [step.from, step.to]).sort((a, b) => a - b);
  let line: Line = { pieces: [], running: false };
  const lines = [line];
  let at = 0;
  for (const token of bashTokens(command)) {
    for (let from = 0; from < token.text.length;) {
      const newline = token.text.indexOf('\n', from);
      const border = borders.find(position => position > at);
      const to = Math.min(token.text.length, newline < 0 ? Infinity : newline === from ? from + 1 : newline, border === undefined ? Infinity : from + border - at);
      const end = at + to - from;
      if (newline !== from) {
        const step = steps.find(candidate => at >= candidate.from && at < candidate.to);
        const first = step?.from === at;
        line.pieces.push({ text: token.text.slice(from, to), className: token.className, step, first });
        if (first && step.state === 'running') line.running = true;
      }
      // Before a newline starts the next line, so a step ending in one is noted on its own.
      for (const step of steps) if (step.to > at && step.to <= end) (line.pieces.at(-1)!.ended ??= []).push(step);
      if (newline === from) {
        line = { pieces: [], running: false };
        lines.push(line);
      }
      at = end;
      from = to;
    }
  }
  return lines;
}

/** What one command of a script did; the call's own exit code is on the card already, so it is not repeated here. */
function StepNote({ step, callId, exitCode }: { step: Step; callId: string; exitCode: number | undefined }) {
  const { state, ms, exit, runs, from } = step;
  if (state === 'running') {
    return (
      <span className="step-note">
        <Elapsed callId={`${callId}:${from}:${runs ?? 1}`} />
      </span>
    );
  }
  if (state !== 'ok' && state !== 'fail') return null;
  const note = [
    runs !== undefined && runs > 1 && `ran ${runs} times`,
    state === 'fail' && exit !== exitCode && (exit === undefined ? 'failed' : `exit ${exit}`),
    ms !== undefined && ms >= 100 && `took ${formatDuration(ms)}`,
  ]
    .filter(Boolean)
    .join(', ');
  return note ? (
    <span className="step-note" data-state={state}>
      {note}
    </span>
  ) : null;
}

const STEP_MARKS: Partial<Record<Step['state'], string>> = { fail: '×', skipped: '↷' };

/** A bash command with the step it is on in focus. */
function Command({ command, steps, running, callId, exitCode }: { command: string; steps: Step[]; running: boolean; callId: string; exitCode: number | undefined }) {
  const box = useRef<HTMLDivElement | null>(null);
  const { ref: restore, onScroll } = useKeptTop(`${useContext(BoxOwner)}:command`);
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      box.current = element;
      restore(element);
    },
    [restore],
  );
  const lines = useMemo(() => commandLines(command, steps), [command, steps]);
  const current = steps.find(step => step.state === 'running')?.from;
  // Scrolls this box only; `scrollIntoView` would move the transcript too.
  useLayoutEffect(() => {
    const element = box.current!;
    const line = element.querySelector('[data-current]');
    if (!line) return;
    const top = line.getBoundingClientRect().top - element.getBoundingClientRect().top;
    if (top < 0 || top + line.clientHeight > element.clientHeight) element.scrollTop += top - element.clientHeight / 3;
  }, [current]);
  return (
    <div className="card-command command-steps" ref={attach} onScroll={onScroll} data-running={running}>
      {lines.map((line, index) => (
        <div key={index} className="command-line" data-current={line.running || undefined}>
          {line.pieces.map((piece, position) => (
            <Fragment key={position}>
              <span className={piece.className ? `piece ${piece.className}` : 'piece'} data-state={piece.step?.state} data-mark={piece.first ? STEP_MARKS[piece.step!.state] : undefined}>
                {piece.text}
              </span>
              {piece.ended?.map(step => (
                <StepNote key={step.from} step={step} callId={callId} exitCode={exitCode} />
              ))}
            </Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}

const PHASE_MARKS = { pending: '☐', in_progress: '▶', completed: '☑', abandoned: '☐' };

function Todos({ phases }: { phases: NonNullable<ToolItem['todos']> }) {
  return (
    <>
      {phases.map(phase => (
        <section key={phase.name} className="todos" aria-label={phase.name}>
          <strong>{phase.name}</strong>{' '}
          <span className="faint">
            {phase.tasks.filter(task => task.status === 'completed').length}/{phase.tasks.length}
          </span>
          {phase.tasks.map((task, index) => (
            <div key={index} data-status={task.status}>
              <span className="todo-mark" role="img" aria-label={task.status.replace('_', ' ')}>
                {PHASE_MARKS[task.status]}
              </span>
              <span>{task.content}</span>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}

const Rule = () => <div className="card-rule">Output</div>;

const OUTPUT_LINES = 10;

/** `text` with its diagnostic lines coloured; the runs between them stay plain strings. */
function toned(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let plain = 0;
  for (let at = 0; at < text.length;) {
    const newline = text.indexOf('\n', at);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(at, end);
    const tone = lineTone(line);
    if (tone) {
      if (at > plain) nodes.push(text.slice(plain, at));
      nodes.push(
        <span key={at} data-tone={tone}>
          {line}
        </span>,
      );
      plain = end;
    }
    at = end + 1;
  }
  if (!nodes.length) return text;
  nodes.push(text.slice(plain));
  return nodes;
}

/** A command's output, folded to its last lines; JSON and markup are shown from their start instead, as their ends say little. */
function Output({ text, live }: { text: string; live: boolean }) {
  const [expanded, setExpanded] = useKept(`${useContext(BoxOwner)}:expanded`, false);
  const pretty = useMemo(() => (live ? { text, json: false } : prettyOutput(text)), [text, live]);
  const page = live ? undefined : documentLanguage(text);
  const laidOut = useFormatted(pretty.text, page, live, 200);
  const language = pretty.json ? 'json' : page;
  const all = laidOut.endsWith('\n') ? laidOut.slice(0, -1) : laidOut;
  let cut = language ? -1 : all.length;
  for (let line = 0; line < OUTPUT_LINES && cut >= 0; line++) cut = cut === 0 ? -1 : all.lastIndexOf('\n', cut - 1);
  let hidden = 0;
  if (cut >= 0) for (let at = all.indexOf('\n'); at >= 0 && at <= cut; at = all.indexOf('\n', at + 1)) hidden++;
  const shown = expanded ? all : all.slice(cut + 1);
  const coloured = useMemo(() => (language ? null : toned(shown)), [language, shown]);
  const html = useMemo(() => (language ? markupHtml(shown, language) : null), [language, shown]);
  return (
    <>
      {hidden > 0 && (
        <button className="link earlier" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? 'Collapse' : `(${hidden} earlier lines) Expand`}
        </button>
      )}
      {/* A new box for JSON and markup, which must not stay scrolled to the end the running output was followed to. */}
      <LiveBox key={language ?? 'output'} className="card-scroll" slot={language ?? 'output'} live={live}>
        {html ? <pre dangerouslySetInnerHTML={html} /> : <pre>{coloured}</pre>}
      </LiveBox>
    </>
  );
}

/** `code` laid out once it is complete, if `formattable`; as sent until then. */
function useFormatted(code: string, language: unknown, live: boolean, dense: number) {
  const format = !live && formattable(code, language, dense) ? (language as string) : undefined;
  const [done, setDone] = useState<{ from: string; to: string }>();
  useEffect(() => {
    if (!format || formatted(code, format) !== undefined) return;
    let current = true;
    void formatCode(code, format).then(to => current && setDone({ from: code, to }));
    return () => {
      current = false;
    };
  }, [code, format]);
  return (format && (formatted(code, format) ?? (done?.from === code ? done.to : undefined))) || code;
}

/** A file as the agent wrote it, laid out only when it is minified. */
function Written({ text, live, path }: { text: string; live: boolean; path?: string }) {
  const extension = path && /\.(\w+)$/.exec(path)?.[1]?.toLowerCase();
  return <Code text={useFormatted(text, extension, live, 200)} live={live} path={path} />;
}

/** The code a command card runs, highlighted when highlight.js knows the language. */
function Source({ text: sent, language, live, prompt = '' }: { text: string; language: unknown; live: boolean; prompt?: string }) {
  // A shell command is shown as it was typed.
  const text = useFormatted(sent, prompt ? undefined : language, live, 100);
  const html = useMemo(
    () => (typeof language === 'string' && hljs.getLanguage(language) ? { __html: prompt + hljs.highlight(text, { language, ignoreIllegals: true }).value } : null),
    [text, language, prompt],
  );
  return html ? <pre dangerouslySetInnerHTML={html} /> : <pre>{prompt + text}</pre>;
}

/** The inside of a tool's card. */
function Sections({ item }: { item: ToolItem }) {
  const { callId, name, status, output, diff, steps, todos, firstLine } = item;
  const running = status === 'running';
  const args = (item.args ?? {}) as Record<string, unknown>;
  const path = typeof args.path === 'string' ? args.path : undefined;
  // An approval is decided on the full arguments.
  if (status !== 'pending') {
    const printed =
      output &&
      (name === 'bash' || name === 'eval' ? (
        <Output text={output} live={running} />
      ) : (
        <LiveBox className="card-scroll" slot="output" live={running}>
          <Tail text={output} live={running} />
        </LiveBox>
      ));
    const field = name === 'write' ? args.content : name === 'bash' ? args.command : name === 'eval' ? args.code : undefined;
    const main = typeof field === 'string' ? field : '';
    if ((name === 'write' || name === 'bash' || name === 'eval') && (main || running)) {
      return (
        <>
          {name === 'write' ? (
            <LiveBox className="card-scroll" slot="main" live={running}>
              <Written text={main} live={running} path={running ? undefined : path} />
            </LiveBox>
          ) : name === 'bash' && steps?.length ? (
            <Command command={main} steps={steps} running={running} callId={callId} exitCode={item.exitCode} />
          ) : (
            <LiveBox className="card-command" slot="main" live={running}>
              <Source text={main} language={name === 'bash' ? 'bash' : args.language} live={running} prompt={name === 'bash' ? '$ ' : ''} />
            </LiveBox>
          )}
          {printed && <Rule />}
          {printed}
        </>
      );
    }
    const patch = running && name === 'edit' ? patchText(args) : '';
    if (patch) {
      return (
        <LiveBox className="card-scroll" slot="patch" live>
          <Tail text={patch} live />
        </LiveBox>
      );
    }
    if (todos) {
      return (
        <LiveBox className="card-scroll prose" slot="todos" live={false}>
          <Todos phases={todos} />
        </LiveBox>
      );
    }
    if (name === 'read' && status === 'done' && firstLine !== undefined) {
      return (
        <LiveBox className="card-scroll" slot="read" live={false}>
          <Code text={output} live={false} path={path} first={firstLine} />
        </LiveBox>
      );
    }
    if ((name === 'wait' || name === 'web_search') && !running && output) {
      return (
        <LiveBox className="card-scroll prose" slot="answer" live={false}>
          <Markdown text={output} />
        </LiveBox>
      );
    }
    if (!diff && printed) return printed;
  }
  return (
    <>
      <LiveBox className="card-scroll" slot="args" live={false}>
        {diff ? <Diff diff={diff} /> : <Arguments args={item.args} />}
      </LiveBox>
      {output && (!diff || status === 'error') && (
        <>
          <Rule />
          <LiveBox className="card-scroll" slot="failure" live={false}>
            <pre>{output}</pre>
          </LiveBox>
        </>
      )}
    </>
  );
}

/** omp's frame: the title sits in the top border and the time and exit code in the bottom one. */
function Card({ item, title }: { item: ToolItem; title: string }) {
  const { status, ms, timeoutMs, exitCode, callId } = item;
  const running = status === 'running';
  const limit = timeoutMs === undefined ? '' : `/${formatDuration(timeoutMs)}`;
  return (
    <fieldset className="card" data-status={status}>
      <legend className="ellipsis" title={title}>
        {title}
      </legend>
      <Sections item={item} />
      {(running || ms !== undefined || !!exitCode) && (
        <div className="card-foot">
          {running ? (
            <>
              <Elapsed callId={callId} />
              {limit && <span>{limit}</span>}
            </>
          ) : (
            ms !== undefined && (
              <span>
                ⏱ {formatDuration(ms)}
                {limit}
              </span>
            )
          )}
          {!!exitCode && (
            <span className="removed">
              {ms !== undefined && '· '}✘ {exitCode}
            </span>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** These say what they are doing before they print anything. */
const OPENS_AT_ONCE: Record<string, true> = { write: true, edit: true, bash: true, eval: true };

/** The skill a `read` of `skill://name[/path][:lines]` loads. */
function skillRead({ name, args }: ToolItem) {
  const path = name === 'read' ? (args as { path?: unknown } | undefined)?.path : undefined;
  return typeof path === 'string' && path.startsWith('skill://')
    ? path
        .slice(8)
        .split('/')[0]!
        .replace(/(:(raw|\d[\d,+-]*))+$/, '')
    : '';
}

/** True once a call has run long enough to be worth opening, so quick ones do not flash. */
function useSlow(running: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setSlow(true), 300);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [running]);
  return running && slow;
}

export function WorkerChip({ worker }: { worker: AgentMeta }) {
  return (
    <button className="worker-chip" title={workerPath(worker.id)} onClick={() => showWorker(worker.id)}>
      <StatusGlyph status={dotStatus(worker)} />
      <span className="ellipsis">{workerName(worker.id)}</span>
      <span className="faint">{STATUS_LABEL[worker.status]}</span>
    </button>
  );
}

interface ToolProps {
  item: ToolItem;
  /** The transcript's `memory`. */
  memory: string;
  /** Workers this call started. */
  workers: AgentMeta[];
  onDecide?: (callId: string, approve: boolean) => void;
  /** A checklist a later one replaced. */
  superseded?: boolean;
}

const Tool = memo(function Tool({ item, memory, workers, onDecide, superseded }: ToolProps) {
  /** What the user chose by clicking; until then a running call is open and a finished one folded. */
  const [chosen, setChosen] = useKept<boolean | null>(`${memory}:${item.callId}`, null);
  const pending = item.status === 'pending';
  const browser = item.name === 'browser_tab';
  // A task shows its workers; browser steps keep their details folded until clicked.
  const slow = useSlow(item.status === 'running' && item.name !== 'task' && !browser);
  const skill = skillRead(item);
  // Runs and the latest checklist stay on show after they finish.
  const stays = item.status !== 'running' && (item.name === 'bash' || item.name === 'eval' || (!!item.todos && !superseded));
  const open = pending || (chosen ?? (stays || (slow && !skill && (!!OPENS_AT_ONCE[item.name] || !!item.output))));
  useEffect(() => {
    if (item.status === 'running') return;
    // The call's own start and its steps'.
    for (const key of runningSince.keys()) if (key === item.callId || key.startsWith(`${item.callId}:`)) runningSince.delete(key);
  }, [item.status, item.callId]);
  const subject = browser ? browserStep(item) : (item.name === 'edit' && editedFiles(item.args)) || headline(item.args);
  const line = item.idle ? item.output.trim().split('\n', 1)[0] : workers.length ? '' : subject;
  const tasks = item.todos?.reduce((count, phase) => count + phase.tasks.length, 0);
  const title = tasks !== undefined ? `Todo ${tasks} ${tasks === 1 ? 'task' : 'tasks'}` : item.intent || `${toolTitle(item.name)} ${subject}`;
  return (
    <div className="tool" data-status={item.status} data-idle={item.idle} data-skill={skill || undefined} data-browser={browser || undefined}>
      <button className="tool-head" onClick={() => setChosen(!open)} aria-expanded={open}>
        <span className="tool-mark" role="img" aria-label={TOOL_STATUS[item.status]} title={TOOL_STATUS[item.status]}>
          {toolGlyph(item)}
        </span>
        {browser ? (
          <span className="browser-step" title={subject}>
            {item.status === 'error' && <span className="removed">Failed · </span>}
            {subject}
          </span>
        ) : (
          <>
            <span className="tool-name">{skill ? `Using skill: ${skill}` : toolTitle(item.name)}</span>
            {/* An open row's card already shows both. */}
            {!open && item.intent && <span className="tool-intent ellipsis">{item.intent}</span>}
            {!open && <span className="tool-line">{line}</span>}
          </>
        )}
        <Facts item={item} />
        <Icon name="chevron" />
      </button>
      {workers.length > 0 && (
        <div className="tool-workers">
          {workers.map(worker => (
            <WorkerChip key={worker.id} worker={worker} />
          ))}
        </div>
      )}
      {open && (
        <div className="tool-body">
          <BoxOwner value={`${memory}:${item.callId}`}>
            <Card item={item} title={title} />
          </BoxOwner>
        </div>
      )}
      {pending && onDecide && item.name !== 'ask_user' && (
        <div className="row">
          <button className="primary" onClick={() => onDecide(item.callId, true)}>
            Approve
          </button>
          <button onClick={() => onDecide(item.callId, false)}>Reject</button>
        </div>
      )}
      {pending && item.name === 'ask_user' && <p className="faint">Answer this question in Open WebUI. The worker continues here afterwards.</p>}
    </div>
  );
});

const Thinking = memo(function Thinking({ item, keptKey }: { item: Extract<Item, { kind: 'thinking' }>; keptKey: string }) {
  const [chosen, setChosen] = useKept<boolean | null>(keptKey, null);
  const open = chosen ?? !!item.live;
  const label = item.live ? 'Thinking' : item.ms ? `Thought for ${formatDuration(item.ms)}` : 'Thought';
  return (
    <div className="thinking" data-live={item.live}>
      <button onClick={() => setChosen(!open)} aria-expanded={open}>
        {label}
        {!open && <span className="thinking-tail">{item.text.trim().split('\n').at(-1)}</span>}
        <Icon name="chevron" />
      </button>
      {open &&
        (item.live ? (
          item.text.trim() && (
            <BoxOwner value={keptKey}>
              <LiveBox slot="thought" live>
                <Tail text={item.text} live />
              </LiveBox>
            </BoxOwner>
          )
        ) : (
          <Markdown text={item.text} />
        ))}
    </div>
  );
});

/** Long hand-offs and job results fold after a few lines. */
function Foldable({ text, keptKey }: { text: string; keptKey: string }) {
  const [open, setOpen] = useKept(keptKey, false);
  const long = text.length > 600 || text.split('\n').length > 7;
  return (
    <>
      <div className={long && !open ? 'plain folded' : 'plain'}>{text}</div>
      {long && (
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </>
  );
}

function SenderAvatar({ sender }: { sender: string }) {
  const name = sender.replace(/(?:Engineer|Designer)$/, '') || sender;
  const initials = name.match(/[A-Z]/g);
  const letters = initials && initials.length > 1 ? initials[0]! + initials[1]! : Array.from(name.toUpperCase()).slice(0, 2).join('');
  let hue = 0;
  for (let i = 0; i < sender.length; i++) hue = (hue * 37 + sender.charCodeAt(i)) % 360;
  return (
    <span className="sender-avatar" aria-hidden="true" style={{ backgroundColor: `oklch(48% 0.13 ${hue})` }}>
      {letters}
    </span>
  );
}

const NO_WORKERS: AgentMeta[] = [];

interface Props {
  /** Only the orchestrator can draft tasks from replies. */
  onDraft?(draft: { source: string; text: string }): void;
  /** Whose transcript it is, as `pinKey` writes it: its scroll and folds are kept under it. */
  memory: string;
  items: Item[];
  workers?: AgentMeta[];
  /** Who gave this agent its task. */
  parent?: string;
  onDecide?: ToolProps['onDecide'];
  empty: string;
  /** Whether the agent is at work, not waiting on anyone. */
  running?: boolean;
}

export function Transcript(props: Props) {
  return <TranscriptBody key={`${props.memory}:${!!props.items.length}`} {...props} />;
}

function TranscriptBody({ memory, items, workers = NO_WORKERS, parent = 'Orchestrator', onDecide, empty, running, onDraft }: Props) {
  const keys = useMemo(() => itemKeys(items), [items]);
  const [first, setFirst] = useState(() => initialStart(items, keys, anchors.get(memory)?.key));
  const start = first && first >= items.length ? transcriptStart(items) : first;
  if (start !== first) setFirst(start);
  const { rows, visible } = useMemo(() => {
    const rows: number[] = [];
    const visible: string[] = [];
    for (let index = start; index < items.length; index++) {
      if (!shows(items[index]!)) continue;
      rows.push(index);
      visible.push(keys[index]!);
    }
    return { rows, visible };
  }, [items, keys, start]);
  const [away, setAway] = useState(false);
  const { scroll, hold, newest } = useFollow(true, transcriptPlace(memory, visible), setAway);
  // How many items there were when the end was last in view; replies after that are unread.
  const [seen, setSeen] = useState(items.length);
  if (!away && seen !== items.length) setSeen(items.length);
  const unread = away ? items.slice(seen).filter(item => item.kind === 'text').length : 0;
  const newestLabel = unread ? `Scroll to newest, ${unread} new` : 'Scroll to newest';
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    scroll.onScroll(event);
    const element = event.currentTarget;
    if (!start || !rows.length || element.scrollTop > 240 || atEnd(element)) return;
    const target = element.firstElementChild!.firstElementChild as HTMLElement;
    const offset = target.getBoundingClientRect().top - element.getBoundingClientRect().top;
    flushSync(() => setFirst(transcriptStart(items, start)));
    hold(target, offset);
  };
  useLayoutEffect(() => {
    if (!onDraft) return;
    const reveal = (event: Event) => {
      const source = (event as CustomEvent<string>).detail;
      const index = keys.indexOf(source);
      if (index < 0) return;
      if (index < start) flushSync(() => setFirst(transcriptStart(items, index + 1)));
      const target = document.getElementById(`origin-${source}`);
      if (target) hold(target);
    };
    document.addEventListener('reveal-message', reveal);
    return () => document.removeEventListener('reveal-message', reveal);
  }, [onDraft, keys, start, items, hold]);
  const checklist = items.findLast(item => item.kind === 'tool' && item.todos);
  // A call under way or awaiting approval shows that itself.
  const unheard = running && !items.some(item => item.kind === 'tool' && (item.status === 'running' || item.status === 'pending'));

  return (
    <div className="transcript" ref={scroll.ref} onScroll={onScroll}>
      <div className="transcript-inner">
        {items.length === 0 && <p className="faint">{empty}</p>}
        {rows.map(index => {
          const item = items[index]!;
          const keptKey = `${memory}:${keys[index]}`;
          const origin = onDraft ? `origin-${keys[index]}` : undefined;
          switch (item.kind) {
            case 'user':
              return (
                <div key={index} id={origin} tabIndex={origin ? -1 : undefined} className="user" data-from={item.from}>
                  <span className="from">{item.from === 'you' ? 'You' : parent}</span>
                  {item.text && <Foldable keptKey={keptKey} text={item.text} />}
                  {item.images && (
                    <div className="attached">
                      {item.images.map((source, position) => (
                        <img key={position} src={source} alt="Attached image" />
                      ))}
                    </div>
                  )}
                </div>
              );
            case 'text':
              if (!item.usage && !onDraft) return <Markdown key={index} text={item.text} live={item.live} />;
              return (
                <div key={index} id={origin} tabIndex={origin ? -1 : undefined} className="reply">
                  <Markdown text={item.text} live={item.live} />
                  {item.usage && (
                    <div className="usage">
                      ⏱ {formatDuration(item.usage.ms)} · 🪙 {formatTokens(item.usage.tokens)} · {formatCost(item.usage.cost)}
                    </div>
                  )}
                  {onDraft && !item.live && (
                    <button
                      type="button"
                      className="pin-reply"
                      title="Draft a to-do from this reply or selected text"
                      aria-label="Draft a to-do"
                      onMouseDown={event => event.preventDefault()}
                      onClick={event => {
                        const selection = getSelection();
                        const reply = event.currentTarget.parentElement!;
                        const text = selection && reply.contains(selection.anchorNode) && reply.contains(selection.focusNode) ? selection.toString().trim() : '';
                        onDraft({ source: keys[index]!, text });
                      }}
                    >
                      <Icon name="pin" />
                    </button>
                  )}
                </div>
              );
            case 'thinking':
              return <Thinking key={index} keptKey={keptKey} item={item} />;
            case 'notice':
              if (item.sender) {
                return (
                  <div key={index} className="sender-message">
                    <SenderAvatar sender={item.sender} />
                    <div className="sender-bubble">
                      <strong>{item.sender}</strong>
                      <Foldable keptKey={keptKey} text={item.text} />
                    </div>
                  </div>
                );
              }
              return (
                <div key={index} className="notice" data-level={item.level}>
                  {item.markdown ? <Markdown text={item.text} /> : <Foldable keptKey={keptKey} text={item.text} />}
                </div>
              );
            case 'rule':
              return <RuleCallout key={index} name={item.name} text={item.text} keptKey={keptKey} />;
            case 'skill':
              return (
                <div key={index} className="skill-used">
                  <strong>✦ Using skill: {item.name}</strong>
                  {item.prompt && <Foldable keptKey={keptKey} text={item.prompt} />}
                </div>
              );
            case 'tool': {
              const started = workers.filter(worker => worker.parentCallId === item.callId);
              return <Tool key={index} item={item} memory={memory} workers={started.length ? started : NO_WORKERS} onDecide={onDecide} superseded={!!item.todos && item !== checklist} />;
            }
          }
        })}
        {unheard && <Quiet items={items} memory={memory} />}
      </div>
      {away && (
        <div className="transcript-bottom">
          <button type="button" className="scroll-newest" title={newestLabel} aria-label={newestLabel} onClick={newest}>
            <Icon name="send" />
            {unread > 0 && <span className="unread">{unread > 99 ? '99+' : unread}</span>}
          </button>
        </div>
      )}
    </div>
  );
}
