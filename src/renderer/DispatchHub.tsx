import { useEffect, useState } from 'react';
import type { DispatchStatus } from '../main/dispatch.ts';
import type { AppSnapshot } from '../shared/types.ts';
import { withMemory } from './projectMemory.ts';
import './dispatch.css';

interface Props {
  app: AppSnapshot;
  projectId: string;
  sessionId: string;
  close: () => void;
}

const priorities = ['Low', 'Normal', 'High'];
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
function day(at: number) {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function DispatchHub({ app, projectId }: Props) {
  return projectId ? <DispatchProject key={projectId} app={app} projectId={projectId} /> : <p className="faint">Choose a project to manage its queue and schedules.</p>;
}

function DispatchProject({ app, projectId }: Pick<Props, 'app' | 'projectId'>) {
  const [status, setStatus] = useState<DispatchStatus>();
  const [reload, refresh] = useState(0);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [priority, setPriority] = useState(1);
  const [after, setAfter] = useState<string[]>([]);
  const [minutes, setMinutes] = useState('1440');
  const [limit, setLimit] = useState<string>();
  const [date, setDate] = useState(() => day(Date.now()));
  const { call } = window.arkride;
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const state = await call('dispatchStatus', projectId);
        if (!closed) {
          setStatus(state);
          setReadError('');
        }
      } catch (error) {
        if (!closed) setReadError((error as Error).message);
      } finally {
        if (!closed) timer = setTimeout(read, 3000);
      }
    }
    void read();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [call, projectId, reload]);

  async function act(run: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await run();
      refresh(count => count + 1);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(recurring: boolean) {
    void act(async () => {
      const assignment = { ...app.settings.defaults, isolated: true, approval: 'always-ask' as const };
      const text = withMemory(projectId, prompt.trim());
      if (recurring) await call('dispatchSchedule', projectId, assignment, text, priority, Number(minutes));
      else await call('missionQueue', projectId, assignment, text, after, priority);
      setPrompt('');
      setAfter([]);
    });
  }

  if (!status)
    return readError ? (
      <p className="error-text" role="alert">
        {readError}
      </p>
    ) : (
      <p className="faint">Reading queue and usage…</p>
    );
  const jobs = status.jobs.toSorted((a, b) => Number(b.status === 'queued') - Number(a.status === 'queued') || (a.status === 'queued' ? b.priority - a.priority : b.at - a.at));
  const sessions = status.sessions.filter(session => day(session.at) === date);
  const results = sessions.filter(session => !session.busy && session.completed);
  const failures = sessions.filter(session => !session.busy && !session.completed);
  const extra = jobs.filter(
    job =>
      day(job.at) === date &&
      (job.status === 'failed' || job.status === 'completed') &&
      !sessions.some(session => session.id === job.session && !session.busy && session.completed === (job.status === 'completed')),
  );
  const open = sessions.flatMap(session => (session.open ?? []).map(item => ({ item, title: session.title })));
  const cap = limit ?? String(status.limit ?? '');
  return (
    <div className="dispatch-hub">
      {(error || readError) && (
        <p className="error-text" role="alert">
          {error || readError}
        </p>
      )}
      <section>
        <div className="row">
          <h3>Host queue</h3>
          <span className={status.paused ? 'warn-text' : 'ok-text'}>{status.paused ? 'Paused' : 'Active'}</span>
          <span className="spacer" />
          <label>
            Concurrency{' '}
            <select disabled={busy} value={status.concurrency} onChange={event => void act(() => call('dispatchConcurrency', Number(event.target.value)))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map(n => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <button disabled={busy} onClick={() => void act(() => call('dispatchPause', !status.paused))}>
            {status.paused ? 'Resume queue' : 'Pause queue'}
          </button>
        </div>
        <p className="faint">Applies to queued and scheduled jobs across all projects. Pausing does not stop work already running.</p>
      </section>
      <section>
        <div className="row">
          <h3>Project usage</h3>
          <strong className={status.limit !== undefined && status.cost >= status.limit ? 'warn-text' : ''}>
            {money.format(status.cost)}
            {status.limit !== undefined && ` of ${money.format(status.limit)}`}
          </strong>
          <span className="spacer" />
          <label>
            Project limit (USD) <input type="number" min="0" step="any" value={cap} placeholder="No limit" onChange={event => setLimit(event.target.value)} />
          </label>
          <button
            disabled={busy || limit === undefined}
            onClick={() =>
              void act(async () => {
                await call('dispatchLimit', projectId, cap === '' ? null : Number(cap));
                setLimit(undefined);
              })
            }
          >
            Save limit
          </button>
        </div>
        <p className="faint">
          Reported estimates across saved sessions, including workers. {status.unknown} zero or unknown; {status.running} sessions in flight. Charges can arrive late. At the limit, managed launches
          stop, not existing work or regular chats. Clear the field to remove the limit.
        </p>
      </section>
      <section>
        <label>
          Task
          <textarea rows={3} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="What should the new session do?" />
        </label>
        <div className="row">
          <label>
            Priority{' '}
            <select value={priority} onChange={event => setPriority(Number(event.target.value))}>
              {priorities.map((name, i) => (
                <option value={i} key={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <button className="primary" disabled={busy || !prompt.trim()} onClick={() => submit(false)}>
            Add to queue
          </button>
          <label>
            Every (minutes) <input type="number" min="1" max="525600" value={minutes} onChange={event => setMinutes(event.target.value)} />
          </label>
          <button disabled={busy || !prompt.trim() || !!after.length} onClick={() => submit(true)}>
            Schedule
          </button>
        </div>
        {status.sessions.length > 0 && (
          <details>
            <summary>Wait for completed sessions · {after.length} selected (one-time jobs only)</summary>
            <div className="dispatch-prereqs">
              {status.sessions.map(session => (
                <label key={session.id}>
                  <input type="checkbox" checked={after.includes(session.id)} onChange={event => setAfter(event.target.checked ? [...after, session.id] : after.filter(id => id !== session.id))} />
                  {session.title || 'New session'} · {session.busy ? 'Working' : session.completed ? 'Completed' : 'No completed reply'}
                </label>
              ))}
            </div>
          </details>
        )}
        <p className="faint">New isolated copy · Always ask · Current model defaults and project memory. Scheduled runs start after one interval while the host is on.</p>
      </section>
      <section>
        <h3>Schedules</h3>
        {!status.schedules.length && <p className="faint">No recurring tasks in this project.</p>}
        {status.schedules.map(schedule => (
          <div className="row" key={schedule.id}>
            <div className="dispatch-description">
              <strong>{schedule.prompt.split('\n')[0]}</strong>
              <p className="faint">
                Every {schedule.minutes} min · {schedule.enabled ? `Next ${new Date(schedule.next).toLocaleString()}` : 'Disabled'}
              </p>
            </div>
            <button disabled={busy} onClick={() => void act(() => call('dispatchScheduleAction', schedule.id, schedule.enabled ? 'disable' : 'enable'))}>
              {schedule.enabled ? 'Disable' : 'Enable'}
            </button>
            <button disabled={busy} onClick={() => void act(() => call('dispatchScheduleAction', schedule.id, 'remove'))}>
              Remove
            </button>
          </div>
        ))}
      </section>
      <section>
        <h3>Project jobs</h3>
        {!jobs.length && <p className="faint">No jobs yet.</p>}
        {jobs.map(job => (
          <div className="row" key={job.id}>
            <div className="dispatch-description">
              <strong>{job.prompt.split('\n')[0]}</strong>
              <p className="faint">
                {priorities[job.priority]} · {job.status} · {new Date(job.at).toLocaleString()}
                {job.after.length > 0 && ` · After ${job.after.map(id => status.sessions.find(s => s.id === id)?.title || id).join(', ')}`}
                {job.session && ` · ${status.sessions.find(s => s.id === job.session)?.title || job.session}`}
              </p>
              {job.reason && <p className="error-text">{job.reason}</p>}
            </div>
            {(job.status === 'queued' || job.status === 'starting') && (
              <button disabled={busy} onClick={() => void act(() => call('dispatchCancel', job.id))}>
                Cancel
              </button>
            )}
          </div>
        ))}
      </section>
      <section>
        <div className="row">
          <h3>Daily digest</h3>
          <span className="spacer" />
          <input type="date" aria-label="Digest date" value={date} onChange={event => setDate(event.target.value)} />
        </div>
        <p className="faint">Latest session updates and job outcomes on this date, in your local time.</p>
        {(['Results', 'Failures'] as const).map(group => {
          const entries = group === 'Results' ? results : failures;
          const archived = extra.filter(job => job.status === (group === 'Results' ? 'completed' : 'failed'));
          return (
            <div key={group}>
              <h4>
                {group} · {entries.length + archived.length}
              </h4>
              {entries.map(session => (
                <p key={session.id}>
                  <strong>{session.title || 'New session'}</strong> — {session.result}
                </p>
              ))}
              {archived.map(job => (
                <p key={job.id}>
                  <strong>{job.prompt.split('\n')[0]}</strong> — {job.result || job.reason}
                </p>
              ))}
            </div>
          );
        })}
        <div>
          <h4>Open items · {open.length}</h4>
          {open.map(({ item, title }) => (
            <p key={item.version}>
              <strong>{title || 'New session'}</strong> · {item.kind} — {item.text}
            </p>
          ))}
        </div>
      </section>
    </div>
  );
}
