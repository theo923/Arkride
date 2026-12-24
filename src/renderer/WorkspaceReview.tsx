import { useEffect, useId, useRef, useState } from 'react';
import type { SessionInfo, WorkspaceFile, WorkspaceReview } from '../shared/types.ts';
import { Frame } from './CommandDialogs.tsx';
import { Icon } from './Icon.tsx';
import { useWorkReview } from './OpenItems.tsx';
import { errorText, notify, set } from './store.ts';

const MAX_LINES = 2000;
const MAX_OVERLAPS = 5;
const AGENT_FIRST = 'The session’s agent resolves them first, then finalizing continues by itself.';

interface DiffLines {
  lines: string[];
  /** How many lines past the limit are left out. */
  hidden: number;
}

/** The lines of a unified diff's hunks. What precedes each file's first hunk is git's header, never content. */
function diffLines(text: string): DiffLines {
  const lines: string[] = [];
  let inHunk = false;
  let hidden = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('@@')) inHunk = true;
    else if (line.startsWith('diff --git ')) inHunk = false;
    // Every line of a hunk starts with a marker, so an empty one only ends the text.
    if (!inHunk || !line) continue;
    if (lines.length < MAX_LINES) lines.push(line);
    else hidden++;
  }
  return { lines, hidden };
}

type Diff = 'loading' | { error: string } | DiffLines;

function FileRow({ sessionId, file: { path, status, added, removed } }: { sessionId: string; file: WorkspaceFile }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<Diff>();
  const id = useId();
  const load = () => {
    setDiff('loading');
    window.arkride.call('workspaceDiff', sessionId, path).then(
      text => setDiff(diffLines(text)),
      error => setDiff({ error: errorText(error) }),
    );
  };
  const toggle = () => {
    setOpen(!open);
    if (!open && !diff) load();
  };
  return (
    <li>
      <button type="button" className="review-file" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <Icon name="chevron" />
        <span className="review-path">{path}</span>
        <span className="faint">{status}</span>
        {added === null || removed === null ? (
          <span className="faint">binary</span>
        ) : (
          <span>
            <span className="added">+{added}</span> <span className="removed">-{removed}</span>
          </span>
        )}
      </button>
      <div id={id} hidden={!open}>
        {diff === 'loading' ? (
          <p className="faint" role="status">
            Loading the diff…
          </p>
        ) : !diff ? null : 'error' in diff ? (
          <div className="row">
            <span className="error-text" role="alert">
              {diff.error}
            </span>
            <button type="button" onClick={load}>
              Retry
            </button>
          </div>
        ) : !diff.lines.length ? (
          <p className="faint">No text changes to show</p>
        ) : (
          <>
            <div className="diff" role="region" aria-label={`Changes in ${path}`} tabIndex={0}>
              {diff.lines.map((line, index) => (
                <div key={index} data-change={line[0]}>
                  {line}
                </div>
              ))}
            </div>
            {diff.hidden > 0 && (
              <p className="faint">
                {diff.hidden.toLocaleString()} more {diff.hidden === 1 ? 'line is' : 'lines are'} not shown
              </p>
            )}
          </>
        )}
      </div>
    </li>
  );
}

function FileNotice({ text, files }: { text: string; files: string[] }) {
  return (
    <div className="review-notice">
      <p>{text}</p>
      <ul>
        {files.map(file => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </div>
  );
}

function Notices({ review: { files, unresolved, conflicts, behind, overlaps } }: { review: WorkspaceReview }) {
  return (
    <>
      {unresolved.length > 0 && <FileNotice text={`Conflict markers are still in these files. ${AGENT_FIRST}`} files={unresolved} />}
      {conflicts.length > 0 && <FileNotice text={`The project and this session changed the same lines in these files. ${AGENT_FIRST}`} files={conflicts} />}
      {behind && !conflicts.length && <p className="review-notice">The project changed since this copy was made.{files.length > 0 && ' The changes merge cleanly.'}</p>}
      {overlaps.map(({ sessionId, title, files }) => (
        <p key={sessionId} className="review-notice">
          Also changed in {title || 'New session'}: {files.slice(0, MAX_OVERLAPS).join(', ')}
          {files.length > MAX_OVERLAPS && ` and ${files.length - MAX_OVERLAPS} more`}
        </p>
      ))}
    </>
  );
}

/** What an isolated session changed, and the way to finalize it. */
export function WorkspaceReviewDialog({ info }: { info: SessionInfo }) {
  const sessionId = info.id;
  const dialog = useRef<HTMLDialogElement>(null);
  /** What this dialog last did. The store's notice would carry over to another session's review. */
  const [done, setDone] = useState('');
  const active = info.running;
  /** Counts the reviews asked for. */
  const [asked, setAsked] = useState(0);
  /** `answered` is the request last answered; `version` the one `review` came from, and keys the rows so diffs go with it. */
  const [result, setResult] = useState<{ answered: number; version: number; review?: WorkspaceReview; error?: string }>({ answered: -1, version: 0 });
  const [pending, setPending] = useState<'finalize' | 'update'>();
  const [failure, setFailure] = useState('');
  const reasonId = useId();
  const reload = () => setAsked(count => count + 1);

  useEffect(() => {
    let current = true;
    window.arkride.call('workspaceReview', sessionId).then(
      review => {
        if (current) setResult({ answered: asked, version: asked, review });
      },
      error => {
        if (current) setResult(last => ({ ...last, answered: asked, error: errorText(error) }));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, asked]);

  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) reload();
    wasActive.current = active;
  }, [active]);

  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const { review, version } = result;
  const loading = result.answered !== asked;
  const error = loading ? undefined : result.error;
  const stale = !review || loading || !!error || !!pending || info.finalizing;

  const fail = (reason: unknown) => {
    // The error bar takes it when the dialog was closed meanwhile.
    if (!open.current) return set({ error: errorText(reason) });
    setFailure(errorText(reason));
    reload();
  };
  const succeed = (message: string) => {
    setDone(message);
    notify(message);
    reload();
  };
  const start = (action: 'finalize' | 'update') => {
    setFailure('');
    setDone('');
    setPending(action);
  };
  const finalize = (reviewed: string[]) => {
    start('finalize');
    window.arkride.call('workspaceFinalize', sessionId, review!.revision, reviewed).then(
      outcome => {
        setPending(undefined);
        if (outcome === 'finalized') notify('Finalized');
        // Resolving shows the agent at work.
        dialog.current?.close();
      },
      (reason: unknown) => {
        setPending(undefined);
        fail(reason);
      },
    );
  };
  const update = () => {
    start('update');
    window.arkride.call('workspaceUpdate', sessionId).then(
      conflicting => {
        setPending(undefined);
        // The agent is resolving them: show it at work.
        if (conflicting.length) return dialog.current?.close();
        succeed('Updated from the project');
      },
      (reason: unknown) => {
        setPending(undefined);
        fail(reason);
      },
    );
  };

  const unresolved = !!review?.unresolved.length;
  const blocked = active ? 'Wait until the session stops working to finalize.' : '';
  const disabled = stale || !!blocked;
  const { submit, confirmation, label } = useWorkReview([sessionId, ...(info.mergeSources ?? [])], () => dialog.current?.close(), finalize, 'Finalize', disabled);

  return (
    <Frame
      dialog={dialog}
      title="Finalize changes"
      className="review"
      header={
        <div className="row">
          <span className="faint">{review && `${review.files.length} changed ${review.files.length === 1 ? 'file' : 'files'}`}</span>
          <span className="spacer" />
          <button type="button" className="icon-button" aria-label="Refresh changes" title="Refresh" aria-busy={loading} disabled={loading || !!pending} onClick={reload}>
            <Icon name="refresh" />
          </button>
        </div>
      }
      footer={
        <>
          {failure && (
            <span className="error-text" role="alert">
              {failure}
            </span>
          )}
          {blocked && (
            <span id={reasonId} className="faint review-reason" role="status">
              {blocked}
            </span>
          )}
          {/* The notice bar is behind the dialog, and silent to screen readers there. */}
          <span className="ok-text" role="status">
            {done}
          </span>
          <span className="spacer" />
          <button type="button" onClick={() => dialog.current!.close()}>
            Close
          </button>
          {review?.behind && (
            <button type="button" disabled={stale || active || unresolved} onClick={update}>
              {pending === 'update' ? 'Updating…' : 'Update from project'}
            </button>
          )}
          <button type="button" className="primary" disabled={disabled} aria-describedby={blocked ? reasonId : undefined} onClick={submit}>
            {pending === 'finalize' || info.finalizing ? 'Finalizing…' : label}
          </button>
        </>
      }
    >
      {confirmation}
      {loading && (
        <p className="faint" role="status">
          Loading changes…
        </p>
      )}
      {error && (
        <div className="row">
          <span className="error-text" role="alert">
            {error}
          </span>
          <button type="button" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {review && (
        <>
          <p className="faint">
            {review.files.length
              ? 'Merges these changes into the project folder, then deletes the isolated copy, including files git ignores. Your next message sets up a new copy.'
              : 'There are no changes: finalizing only removes the isolated copy, including files git ignores. Your next message sets up a new copy.'}
          </p>
          <div role="status" className="review-notices">
            <Notices review={review} />
          </div>
          {review.files.length ? (
            <ul className="review-files" aria-label="Changed files">
              {review.files.map(file => (
                <FileRow key={`${version}:${file.path}`} sessionId={sessionId} file={file} />
              ))}
            </ul>
          ) : (
            <p className="faint">No changes yet</p>
          )}
        </>
      )}
    </Frame>
  );
}
