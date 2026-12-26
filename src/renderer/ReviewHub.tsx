import { useEffect, useMemo, useState } from 'react';
import type { AppSnapshot, SessionInfo, SessionSnapshot, WorkspaceReview } from '../shared/types.ts';
import { ReviewActions } from './ReviewActions.tsx';
import { ReviewScreenshots } from './ReviewScreenshots.tsx';
import { ReviewChanges } from './WorkspaceReview.tsx';
import { radarPaths, readyForReview, reviewEvidence } from './reviewModel.ts';
import { errorText, formatCost, formatTokens, openSession, set, STATUS_LABEL } from './store.ts';

interface Props {
  app: AppSnapshot;
  projectId: string;
  sessionId: string;
  selectSession: (id: string) => void;
  close: () => void;
}

function Evidence({ session }: { session: SessionSnapshot }) {
  const tools = useMemo(() => reviewEvidence(session), [session]);
  const remaining = session.todos.flatMap(phase => phase.tasks.filter(task => task.status !== 'completed'));
  const checks = tools.filter(item => item.check);
  const failures = checks.filter(({ tool }) => tool.status === 'error' || (tool.exitCode !== undefined && tool.exitCode !== 0));
  const [expanded, expand] = useState(false);
  const [all, show] = useState(false);
  const list = all || !checks.length ? tools : checks;
  const cost = session.agents.reduce((sum, agent) => sum + agent.meta.cost, 0);
  const tokens = session.agents.reduce((sum, agent) => sum + agent.meta.tokens, 0);
  return (
    <>
      <p className="faint">
        {formatTokens(tokens)} tokens · {formatCost(cost)} reported cost
      </p>
      {remaining.map((task, i) => (
        <p key={i}>
          <strong>{task.status.replace('_', ' ')}</strong> · {task.content}
        </p>
      ))}
      <details className="review-evidence" onToggle={event => expand(event.currentTarget.open)}>
        <summary>
          Tool evidence · {checks.length} possible checks · {tools.length} calls {!!failures.length && <span className="error-text"> · {failures.length} failed checks</span>}
        </summary>
        {!tools.length && <p className="faint">No recorded calls. Verification unknown.</p>}
        {!!tools.length && <p className="faint">Checks are identified by command name, not proof of a pass. Inspect the recorded result.</p>}
        {!!checks.length && checks.length !== tools.length && (
          <label>
            <input type="checkbox" checked={all} onChange={e => show(e.target.checked)} /> Show all tools
          </label>
        )}
        {expanded &&
          list.map(({ agent, title, tool }, i) => {
            const failed = tool.status === 'error' || (tool.exitCode !== undefined && tool.exitCode !== 0);
            return (
              <details key={`${agent}:${tool.callId}:${i}`}>
                <summary>
                  <strong className={failed ? 'error-text' : 'faint'}>
                    {agent} · {tool.status}
                    {tool.exitCode !== undefined && ` · exit ${tool.exitCode}`}
                  </strong>{' '}
                  {title.slice(0, 160)}
                </summary>
                <pre>
                  {title}
                  {'\n'}
                  {tool.output || 'No output recorded.'}
                </pre>
              </details>
            );
          })}
      </details>
    </>
  );
}

function SessionReview({ info, close, refresh }: { info: SessionInfo; close: () => void; refresh: number }) {
  const [version, ask] = useState(0);
  const [result, setResult] = useState<{ review?: WorkspaceReview; session?: SessionSnapshot; error?: string }>({});
  const [loading, load] = useState(true);
  const { id, hasCopy, running, updatedAt } = info;
  const reload = () => ask(n => n + 1);
  useEffect(() => {
    let current = true;
    load(true);
    Promise.allSettled([window.arkride.call('openSession', id), hasCopy ? window.arkride.call('workspaceReview', id) : undefined]).then(([session, changes]) => {
      if (!current) return;
      setResult({
        session: session.status === 'fulfilled' ? session.value : undefined,
        review: changes.status === 'fulfilled' ? changes.value : undefined,
        error: [session, changes].flatMap(r => (r.status === 'rejected' ? [errorText(r.reason)] : [])).join(' '),
      });
      load(false);
    });
    return () => {
      current = false;
    };
  }, [id, hasCopy, running, refresh, version]);
  function open(finalize: boolean) {
    close();
    void openSession(id);
    if (finalize) set({ dialog: 'review' });
  }
  const { session, review, error } = result;
  const disabled = loading || !!error;
  const risks = review && radarPaths(review);
  return (
    <section className="review-detail" aria-label="Session review">
      <div className="row">
        <h3>{info.title || 'New session'}</h3>
        <span className="faint">{STATUS_LABEL[info.status]}</span>
        <span className="spacer" />
        <button type="button" onClick={() => open(false)}>
          Open session
        </button>
        <button type="button" disabled={loading} onClick={reload}>
          Refresh review
        </button>
        {hasCopy && (
          <button type="button" className="primary" disabled={info.inBatch || info.mergingFiles || info.finalizing} onClick={() => open(true)}>
            Open finalize
          </button>
        )}
      </div>
      <p className="review-summary">{info.summary || 'No summary recorded.'}</p>
      {info.openItems?.map(item => (
        <p key={item.id} className="review-notice">
          <strong>{item.deferred ? 'Deferred' : item.kind}</strong> · {item.text}
        </p>
      ))}
      {loading && (
        <p role="status" className="faint">
          Loading review…
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {session && <Evidence session={session} />}
      {hasCopy && review && (
        <>
          <strong>
            {review.files.length} changed files{review.behind && ' · Project moved ahead'}
          </strong>
          {risks &&
            Array.from(risks, ([path, reasons]) => (
              <p className="review-notice" key={path}>
                <code>{path}</code> · {[...reasons].join(' · ')}
              </p>
            ))}
          <ReviewChanges info={info} review={review} disabled={disabled} reload={reload} version={version + refresh} />
        </>
      )}
      {!hasCopy && (
        <>
          <p className="faint">No isolated copy. Approval tracks the session result, not project files.</p>
          <ReviewActions info={info} reload={reload} disabled={disabled || info.status !== 'completed'} />
        </>
      )}
      <ReviewScreenshots id={id} revision={loading ? '' : hasCopy ? (review?.revision ?? '') : String(updatedAt)} />
    </section>
  );
}

function Radar({ sessions, selectSession, refresh }: { sessions: SessionInfo[]; selectSession: Props['selectSession']; refresh: () => void }) {
  const [rows, show] = useState<{ id: string; paths?: Map<string, Set<string>>; error?: string }[]>([]);
  const [running, scan] = useState(false);
  const [scanned, record] = useState('');
  const copies = sessions.filter(s => s.hasCopy);
  const fingerprint = JSON.stringify(copies.map(s => [s.id, s.updatedAt, s.running]));
  const [targets, choose] = useState<string[]>([]);
  useEffect(() => {
    if (!targets.length) return;
    let current = true;
    async function run() {
      for (const id of targets) {
        try {
          const review = await window.arkride.call('workspaceReview', id);
          if (!current) return;
          const paths = radarPaths(review);
          show(rows => [...rows, { id, paths }]);
        } catch (reason) {
          if (!current) return;
          show(rows => [...rows, { id, error: errorText(reason) }]);
        }
      }
      scan(false);
    }
    void run();
    return () => {
      current = false;
    };
  }, [targets]);
  return (
    <section className="review-radar" aria-label="Conflict radar">
      <div className="row">
        <strong>Conflict radar</strong>
        <span className="faint">{copies.length} project copies</span>
        <button
          type="button"
          disabled={running || !copies.length}
          onClick={() => {
            show([]);
            scan(true);
            record(fingerprint);
            choose(copies.map(s => s.id));
            refresh();
          }}
        >
          Refresh radar
        </button>
        {running && (
          <span role="status">
            Checked {rows.length} of {targets.length}
          </span>
        )}
        {scanned && scanned !== fingerprint && <span className="warn-text">Sessions changed. Refresh radar.</span>}
      </div>
      {!running && scanned && rows.every(row => row.paths?.size === 0) && <span role="status">No overlapping files or conflicts found.</span>}
      {rows.map(({ id, paths, error }) => {
        const s = copies.find(s => s.id === id);
        if (!s || (!paths?.size && !error)) return null;
        return (
          <div key={id}>
            <button className="link" type="button" onClick={() => selectSession(id)}>
              {s.title || 'New session'}
            </button>
            {error && <p className="error-text">{error}</p>}
            {paths &&
              Array.from(paths, ([path, reasons]) => (
                <p key={path}>
                  <code>{path}</code> · {[...reasons].join(' · ')}
                </p>
              ))}
          </div>
        );
      })}
    </section>
  );
}

export function ReviewHub({ app, projectId, sessionId, selectSession, close }: Props) {
  const ready = readyForReview(app.sessions);
  const info = app.sessions.find(s => s.id === sessionId) ?? ready[0];
  const project = info?.projectId || projectId;
  const [refresh, bump] = useState(0);
  return (
    <div className="review-hub">
      <section className="review-inbox" aria-label="Ready across projects">
        <h3>Review inbox</h3>
        <p className="faint">{ready.length} ready across all projects</p>
        {ready.map(s => (
          <button type="button" key={s.id} aria-pressed={s.id === info?.id} onClick={() => selectSession(s.id)}>
            <span className="faint">{app.projects.find(p => p.id === s.projectId)?.name}</span>
            <strong>{s.title || 'New session'}</strong>
            {s.summary && <span className="review-excerpt">{s.summary}</span>}
            {!!s.openItems?.length && <span className="warn-text">{s.openItems.length} open</span>}
          </button>
        ))}
      </section>
      <div className="review-main">
        <Radar key={project} sessions={app.sessions.filter(s => s.projectId === project)} selectSession={selectSession} refresh={() => bump(n => n + 1)} />
        {info ? <SessionReview key={info.id} info={info} close={close} refresh={refresh} /> : <p className="faint">Select a session to inspect its work.</p>}
      </div>
    </div>
  );
}
