import { useEffect, useState } from 'react';
import type { SessionInfo } from '../shared/types.ts';
import { errorText, formatCost, formatDuration, openSession, set, useNow } from './store.ts';
import { meanScore, resultOf, rubric, type Arena, type ArenaResult, type Entry } from './teams.ts';

interface Props {
  arena: Arena;
  sessions: SessionInfo[];
  busy: boolean;
  close: () => void;
  save: (next: Arena) => void;
}

function Candidate({
  entry,
  label,
  session,
  revealed,
  winner,
  rate,
  choose,
  close,
}: {
  entry: Entry;
  label: string;
  session?: SessionInfo;
  revealed: boolean;
  winner: boolean;
  rate: (scores: number[], model: string) => void;
  choose: () => void;
  close: () => void;
}) {
  const [result, setResult] = useState<ArenaResult>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const now = useNow(!!session?.running);
  const status = session?.status;
  useEffect(() => {
    if (!status) return;
    let current = true;
    setError('');
    window.arkride.call('openSession', entry.id).then(
      snapshot => {
        if (current) setResult(resultOf(snapshot));
      },
      err => {
        if (current) setError(errorText(err));
      },
    );
    return () => {
      current = false;
    };
  }, [entry.id, status, session?.running, retry]);
  const open = (review: boolean) => {
    void openSession(entry.id);
    if (review) set({ dialog: 'review' });
    close();
  };
  const score = meanScore(entry.scores);
  const canScore = session && !session.running && status === 'completed' && !!result;
  const end = result?.end ?? (session?.running ? now : undefined);
  return (
    <article className="team-stack">
      <div className="team-row">
        <strong>{revealed ? result?.actual || entry.model : label}</strong>
        {winner && <span className="ok-text">Winner</span>}
        <span className="spacer" />
        {session?.needsInput ? 'Needs input' : (status ?? 'Session removed')}
      </div>
      {error && (
        <div className="team-row">
          <span role="alert" className="error-text">
            {error}
          </span>
          <button onClick={() => setRetry(retry + 1)}>Retry</button>
        </div>
      )}
      {session && (
        <>
          <pre>{result?.answer || session.summary || 'No reply yet.'}</pre>
          <div className="team-row">
            <span>{score === undefined ? 'Unrated' : `${score.toFixed(1)} / 5`}</span>
            {revealed && result && (
              <span className="faint">
                {formatCost(result.cost)} · {end && result.start ? formatDuration(end - result.start) : 'Time unknown'}
              </span>
            )}
          </div>
          {!revealed &&
            rubric.map((criterion, index) => (
              <label key={criterion} className="team-row">
                {criterion}
                <span className="spacer" />
                <select
                  aria-label={`${label} ${criterion}`}
                  value={entry.scores[index] || ''}
                  disabled={!canScore}
                  onChange={e => {
                    const scores = rubric.map((_, i) => (i === index ? Number(e.target.value) : (entry.scores[i] ?? 0)));
                    rate(scores, result?.actual || entry.model);
                  }}
                >
                  <option value="">Rate</option>
                  {[1, 2, 3, 4, 5].map(n => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            ))}
          <div className="team-row">
            {(revealed || session.needsInput) && <button onClick={() => open(false)}>{winner ? 'Open winner' : revealed ? 'Open session' : 'Answer in session (shows model)'}</button>}
            {revealed && !winner && (
              <button disabled={!canScore} onClick={choose}>
                Choose winner
              </button>
            )}
            {winner && (
              <button className="primary" disabled={session.running || !session.hasChanges || session.finalizing || session.inBatch} onClick={() => open(true)}>
                {session.finalized ? 'Finalized' : 'Review & finalize'}
              </button>
            )}
          </div>
        </>
      )}
    </article>
  );
}

export function ArenaResults({ arena, sessions, busy, close, save }: Props) {
  const participants = arena.entries.map(entry => sessions.find(s => s.id === entry.id));
  const ready = participants.every((session, i) => !session || (!session.running && (session.status !== 'completed' || meanScore(arena.entries[i]!.scores) !== undefined)));
  return (
    <>
      {!arena.revealed && (
        <p className="faint">
          Score each completed answer before revealing models. 1 = incorrect, untested or out of scope; 3 = partial; 5 = correct, verified or tightly scoped. All three criteria count equally.
        </p>
      )}
      {arena.entries.length < 2 && <p className="warn-text">{busy ? 'Starting second session…' : 'Only one session started. This is not a head-to-head result.'}</p>}
      <div className="team-candidates">
        {arena.entries.map((entry, i) => (
          <Candidate
            key={entry.id}
            entry={entry}
            label={`Answer ${i ? 'B' : 'A'}`}
            session={participants[i]}
            revealed={arena.revealed}
            winner={entry.id === arena.winner}
            close={close}
            rate={(scores, model) => save({ ...arena, entries: arena.entries.with(i, { ...entry, scores, model }) })}
            choose={() => save({ ...arena, winner: entry.id })}
          />
        ))}
      </div>
      {!arena.revealed && (
        <div className="team-row">
          <button disabled={busy || !ready} onClick={() => save({ ...arena, revealed: true })}>
            Lock scores & reveal models
          </button>
        </div>
      )}
    </>
  );
}
