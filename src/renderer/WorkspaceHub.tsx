import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSnapshot, SessionInfo } from '../shared/types.ts';
import type { CheckpointInfo, CheckpointComparison, PreviewStatus } from '../shared/workspaceTools.ts';
import { previewCommand } from '../shared/remotePreview.ts';
import './workspaceHub.css';

interface Props {
  app: AppSnapshot;
  projectId: string;
  sessionId: string;
  close: () => void;
}
export function WorkspaceHub({ app, projectId, sessionId }: Props) {
  const item = app.sessions.find(session => session.projectId === projectId && session.id === sessionId);
  if (!item) return <p className="faint">Choose a session to preview its files or manage checkpoints.</p>;
  if (item.isolated && !item.hasCopy) return <p className="faint">This session has no working copy. Send another message to create one.</p>;
  return <Workspace key={item.id} item={item} />;
}

function Workspace({ item }: { item: SessionInfo }) {
  const { id } = item;
  const panel = !!window.arkride.browser && !window.arkride.pathFor;
  const canPreview = panel || !!window.arkride.pathFor;
  const [preview, setPreview] = useState<PreviewStatus | null>(null);
  const [command, setCommand] = useState(previewCommand);
  const [cwd, setCwd] = useState('');
  const [list, setList] = useState<CheckpointInfo[]>([]);
  const [name, setName] = useState('');
  const [comparison, setComparison] = useState<CheckpointComparison & { entry: CheckpointInfo }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const logs = useRef<HTMLPreElement>(null);
  const { call } = window.arkride;
  const blocked = pending || !!preview?.running || item.running || item.finalizing || item.mergingFiles || item.inBatch;

  const refresh = useCallback(async () => {
    const result = await call('checkpointList', id);
    setList(result.entries);
    setCwd(result.cwd);
  }, [call, id]);
  useEffect(() => {
    void refresh().catch(error => setError(String(error)));
    if (!canPreview) return;
    let mounted = true;
    void call('previewStatus', id).then(
      result => {
        if (mounted && result) {
          setPreview(result);
          if (!panel) setCommand(result.command);
        }
      },
      error => setError(String(error)),
    );
    return () => {
      mounted = false;
    };
  }, [call, canPreview, id, panel, refresh]);
  useEffect(() => {
    if (!preview?.running || pending) return;
    let active = true;
    const timer = setTimeout(() => {
      void call('previewStatus', id).then(
        result => {
          if (active) setPreview(result);
        },
        error => {
          if (active) setError(String(error));
        },
      );
    }, 1200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [call, preview, pending, id]);
  useEffect(() => {
    if (logs.current) logs.current.scrollTop = logs.current.scrollHeight;
  }, [preview?.log]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError('');
    setNotice('');
    setConfirm(false);
    try {
      await action();
    } catch (error) {
      setError(String(error));
    } finally {
      setPending(false);
    }
  }
  function restore() {
    if (!comparison) return;
    void run(async () => {
      try {
        const recovery = await call('checkpointRestore', id, comparison.entry.id, comparison.revision, selected);
        setNotice(`Restored ${selected.length} file${selected.length === 1 ? '' : 's'}. To undo, compare “${recovery.name}”.`);
      } finally {
        setComparison(undefined);
        await refresh();
      }
    });
  }
  return (
    <div className="workspace-hub">
      <p className="faint">
        {item.hasCopy ? 'Isolated copy' : 'Shared project'} · <code>{cwd}</code>
      </p>
      <section>
        <div className="wh-row">
          <h3>Live preview</h3>
          {canPreview && (
            <span className={preview?.state === 'Ready' ? 'wh-ready' : 'faint'} role="status">
              {preview?.state ?? 'Stopped'}
            </span>
          )}
        </div>
        {!canPreview ? (
          <p className="faint">Start previews in the desktop app. A server on a NAS or another computer isn’t on this browser’s loopback address.</p>
        ) : (
          <>
            <div className="wh-row">
              {panel ? (
                <code>{preview?.running ? preview.command : previewCommand}</code>
              ) : (
                <input aria-label="Preview command" spellCheck={false} disabled={preview?.running || pending} value={command} maxLength={2048} onChange={event => setCommand(event.target.value)} />
              )}
              {preview?.running ? (
                <button disabled={pending} onClick={() => void run(async () => setPreview(await call('previewStop', id)))}>
                  Stop preview
                </button>
              ) : (
                <button className="primary" disabled={pending || !command.trim() || !cwd} onClick={() => void run(async () => setPreview(await call('previewStart', id, command)))}>
                  {panel ? 'Request preview' : 'Start preview'}
                </button>
              )}
            </div>
            <p className="faint">
              {panel ? (
                'Approve the startup request on Arkride desktop. The project’s dev script must support host and port options. Only run trusted projects.'
              ) : (
                <>
                  Run only trusted shell commands. Use <code>{'{host}'}</code> and <code>{'{port}'}</code> or the HOST and PORT variables. Keep the server on loopback.
                </>
              )}
            </p>
            {preview?.running && (
              <div className="wh-row">
                <code>{preview.url}</code>
                <button
                  disabled={preview.state !== 'Ready' || pending}
                  onClick={() =>
                    void run(async () => {
                      const live = await call('previewStatus', id);
                      setPreview(live);
                      if (live?.state !== 'Ready' || live.url !== preview.url) throw new Error('Preview is not ready.');
                      await call('openLink', live.url);
                    })
                  }
                >
                  Open in browser
                </button>
              </div>
            )}
            {preview?.log && (
              <pre ref={logs} aria-label="Preview output">
                {preview.log}
              </pre>
            )}
          </>
        )}
      </section>
      <section>
        <div className="wh-row">
          <h3>Checkpoints</h3>
          <span className="faint">{list.length} saved</span>
        </div>
        <p className="faint">Save tracked files and untracked files Git doesn’t ignore. Checkpoints stay in Arkride’s local data, including any secrets in these files.</p>
        <div className="wh-row">
          <input aria-label="Checkpoint name" placeholder="Checkpoint name" value={name} maxLength={100} onChange={event => setName(event.target.value)} />
          <button
            disabled={blocked || !name.trim()}
            onClick={() =>
              void run(async () => {
                await call('checkpointSave', id, name);
                setName('');
                await refresh();
              })
            }
          >
            Save checkpoint
          </button>
        </div>
        {blocked && !pending && <p className="faint">Stop the preview and wait for the workspace to be idle before using checkpoints.</p>}
        {notice && (
          <p role="status" className="wh-ready">
            {notice}
          </p>
        )}
        {list.length > 0 && (
          <div className="wh-list">
            {list.map(entry => (
              <div className="wh-row" key={entry.id}>
                <span>
                  <strong>{entry.name}</strong>
                  <br />
                  <small className="faint">
                    {new Date(entry.at).toLocaleString()} · {entry.count} files
                  </small>
                </span>
                <button
                  disabled={blocked}
                  onClick={() =>
                    void run(async () => {
                      setComparison(undefined);
                      setSelected([]);
                      setComparison({ entry, ...(await call('checkpointCompare', id, entry.id)) });
                    })
                  }
                >
                  Compare
                </button>
              </div>
            ))}
          </div>
        )}
        {comparison && (
          <>
            <h4>Restore from “{comparison.entry.name}”</h4>
            {comparison.files.length === 0 ? (
              <p className="faint">No changes since this checkpoint.</p>
            ) : (
              <>
                <p className="faint">Current size → saved size in bytes. Remove deletes a file created after the checkpoint.</p>
                <div className="wh-list">
                  {comparison.files.map(file => (
                    <label key={file.path} className="wh-row">
                      <input
                        type="checkbox"
                        disabled={pending}
                        checked={selected.includes(file.path)}
                        onChange={event => {
                          setConfirm(false);
                          setSelected(event.target.checked ? [...selected, file.path] : selected.filter(path => path !== file.path));
                        }}
                      />
                      <span>
                        {file.action} · <code>{file.path}</code>
                      </span>
                      <small className="faint">
                        {file.from ?? '—'} → {file.to ?? '—'}
                      </small>
                    </label>
                  ))}
                </div>
                {confirm ? (
                  <>
                    <p role="alert">Apply the listed actions to {selected.length} selected files? A recovery checkpoint will be saved first.</p>
                    <div className="wh-row">
                      <button disabled={blocked} className="primary" onClick={restore}>
                        Confirm restore
                      </button>
                      <button onClick={() => setConfirm(false)}>Cancel</button>
                    </div>
                  </>
                ) : (
                  <div className="wh-row">
                    <button disabled={blocked || !selected.length} onClick={() => setConfirm(true)}>
                      Restore selected ({selected.length})
                    </button>
                    <button
                      disabled={blocked}
                      onClick={() => {
                        setSelected(comparison.files.map(file => file.path));
                        setConfirm(true);
                      }}
                    >
                      Restore all
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
      {pending && <p role="status">Working…</p>}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </div>
  );
}
