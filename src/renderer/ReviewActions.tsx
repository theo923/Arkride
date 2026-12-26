import { useEffect, useState, type ReactNode } from 'react';
import type { SessionInfo, WorkspaceReview } from '../shared/types.ts';
import { approvalKey, reviewPrompt, type Anchor, type ReviewNotes } from './reviewModel.ts';
import { errorText } from './store.ts';
import './review.css';

export type Annotate = (path: string, anchor: Anchor) => ReactNode;

function readNotes(key: string): ReviewNotes {
  return JSON.parse(localStorage.getItem(key) ?? '{"comments":[]}') as ReviewNotes;
}

export function ReviewActions({
  info,
  review,
  disabled,
  reload,
  children,
}: {
  info: SessionInfo;
  review?: WorkspaceReview;
  disabled: boolean;
  reload: () => void;
  children?: (annotate: Annotate) => ReactNode;
}) {
  const key = `review:${info.id}`;
  const [notes, show] = useState(() => readNotes(key));
  const [busy, working] = useState(false);
  const [error, fail] = useState('');
  const [sent, report] = useState(false);
  const [editor, edit] = useState<{ path: string; anchor: Anchor; revision: string }>();
  const [text, write] = useState('');
  const signature = approvalKey(info, review);
  const approved = notes.approval === signature;
  const blocked = disabled || busy || info.running || info.finalizing || info.inBatch || info.mergingFiles || info.needsInput;
  const stale = notes.comments.some(c => c.revision !== review?.revision);
  useEffect(() => {
    const sync = () => show(readNotes(key));
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);

  function save(value: ReviewNotes) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      show(value);
      fail('');
      report(false);
      return true;
    } catch (reason) {
      fail(errorText(reason));
      return false;
    }
  }
  async function apply(send: boolean) {
    working(true);
    fail('');
    report(false);
    try {
      const latest = review ? await window.arkride.call('workspaceReview', info.id) : undefined;
      const current = (await window.arkride.call('snapshot')).sessions.find(s => s.id === info.id);
      if (
        !current ||
        current.running ||
        current.inBatch ||
        current.needsInput ||
        current.finalizing ||
        current.mergingFiles ||
        current.hasCopy !== !!latest ||
        approvalKey(current, latest) !== signature
      ) {
        reload();
        throw new Error('The session changed. Check the refreshed review before continuing.');
      }
      if (send && latest) {
        const prompt = reviewPrompt(latest.revision, notes.comments);
        await window.arkride.call('prompt', info.id, prompt, [], false);
        const stored = readNotes(key);
        if (JSON.stringify(stored.comments) === JSON.stringify(notes.comments)) save({ comments: [] });
        report(true);
      } else save({ ...notes, approval: signature });
    } catch (reason) {
      fail(errorText(reason));
    } finally {
      working(false);
    }
  }
  const draft = editor && (
    <div className="review-comment">
      <label>
        {editor.path} · {editor.anchor.side} line {editor.anchor.number}
        <textarea aria-label="Review comment" autoFocus value={text} rows={3} onChange={event => write(event.target.value)} />
      </label>
      <div className="row">
        <button
          type="button"
          disabled={!text.trim() || blocked || editor.revision !== review?.revision}
          onClick={() => {
            if (save({ comments: [...notes.comments, { ...editor.anchor, path: editor.path, revision: editor.revision, text: text.trim() }] })) {
              edit(undefined);
              write('');
            }
          }}
        >
          Add comment
        </button>
        <button
          type="button"
          onClick={() => {
            edit(undefined);
            write('');
          }}
        >
          Cancel
        </button>
        {editor.revision !== review?.revision && <span className="warn-text">Stale line. Copy your text and choose a new line.</span>}
      </div>
    </div>
  );
  const annotate: Annotate = (path, anchor) => {
    const matches = (line: Anchor & { path: string; revision: string }) => line.path === path && line.revision === review?.revision && line.side === anchor.side && line.number === anchor.number;
    const active = editor && matches({ ...editor.anchor, path: editor.path, revision: editor.revision });
    const marked = notes.comments.some(matches);
    return (
      <>
        <button
          type="button"
          className="review-line"
          aria-label={`Comment on ${path}, ${anchor.side} line ${anchor.number}`}
          title="Add a review comment"
          aria-expanded={!!active}
          disabled={blocked || !!editor}
          onClick={() => edit({ path, anchor, revision: review!.revision })}
        >
          {anchor.number} {marked ? '*' : '+'}
        </button>
        {active && draft}
      </>
    );
  };
  return (
    <div className="review-actions">
      <div className="row">
        {approved && <span className={blocked ? 'warn-text' : 'ok-text'}>{blocked ? 'Approval pending refresh' : 'Approved locally'}</span>}
        {notes.approval && !approved && <span className="warn-text">Stale approval</span>}
        <button
          type="button"
          disabled={approved ? busy : blocked || !!notes.comments.length || !!editor || !!review?.unresolved.length || !!review?.conflicts.length}
          onClick={() => (approved ? save({ comments: notes.comments }) : void apply(false))}
        >
          {approved ? 'Revoke approval' : review ? 'Approve revision' : 'Approve result'}
        </button>
        {review && <code className="faint">{review.revision.slice(0, 10)}</code>}
        {sent && (
          <span role="status" className="ok-text">
            Feedback sent
          </span>
        )}
        {editor && (
          <button
            type="button"
            onClick={() => {
              edit(undefined);
              write('');
            }}
          >
            Cancel comment on {editor.path}:{editor.anchor.number}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {children?.(annotate)}
      {editor && editor.revision !== review?.revision && draft}
      {notes.comments.map((c, index) => (
        <div key={index} className="review-comment">
          <div className="row">
            <strong>
              {c.path} · {c.side} line {c.number}
            </strong>
            {c.revision !== review?.revision && <span className="warn-text">Stale</span>}
            <button type="button" disabled={busy} onClick={() => save({ comments: notes.comments.filter((_, i) => i !== index) })}>
              Remove
            </button>
          </div>
          <p>{c.text}</p>
        </div>
      ))}
      {notes.comments.length > 0 && (
        <div className="row">
          <button type="button" disabled={blocked || stale || !!editor} onClick={() => void apply(true)}>
            Send feedback ({notes.comments.length})
          </button>
          <span className="faint">{stale ? 'Replace stale comments on the new diff first.' : 'Starts a new turn in this session.'}</span>
        </div>
      )}
    </div>
  );
}
