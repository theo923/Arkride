import { useCallback, useEffect, useRef, useState } from 'react';
import type { Bridge } from '../main/preload.ts';
import type { BrowserActionRequest, BrowserStatus } from '../shared/browser.ts';
import { errorText } from './store.ts';

type Access = NonNullable<Bridge['browserAccess']>;
export function BrowserAccess({ access }: { access: Access }) {
  const [status, setStatus] = useState<BrowserStatus>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const sequence = useRef(0);
  const request = useCallback(
    async (action: BrowserActionRequest, id?: string) => {
      const turn = ++sequence.current;
      if (action !== 'status') {
        setBusy(true);
        setProblem('');
      }
      try {
        const result = await access(action, id);
        if (turn === sequence.current) setStatus(result);
      } catch (error) {
        if (turn === sequence.current) setProblem(errorText(error));
      } finally {
        if (action !== 'status') setBusy(false);
      }
    },
    [access],
  );
  useEffect(() => {
    if (busy) return;
    void request('status');
    const timer = setInterval(() => void request('status'), 1000);
    return () => clearInterval(timer);
  }, [busy, request]);
  return (
    <section aria-label="Browser extension">
      <div className="row">
        <strong>Browser extension</strong>
        <span role="status" className={status?.online.length ? 'ok-text' : 'faint'}>
          {!status ? 'Checking access…' : !status.enabled ? 'Off' : status.online.length ? `${status.online.length} connected` : 'Waiting for a browser'}
        </span>
      </div>
      <p className="faint">
        {status?.enabled
          ? 'Match the profile ID in the Arkride panel before approving. Approved profiles can access your workspace and share tab titles and addresses even when the panel is closed.'
          : 'Connect Chrome or Edge on this computer. Enabling access registers a local connector for your user account. Each browser profile needs your approval.'}
      </p>
      {status?.requests.map(({ id, name }) => (
        <div key={id} className="row">
          <strong>{name}</strong>
          <button className="primary" disabled={busy} onClick={() => void request('approve', id)}>
            Approve profile
          </button>
        </div>
      ))}
      {status?.profiles.map(({ id, name }) => (
        <div key={id} className="row">
          <label className="check">
            <input type="radio" name="browser-profile" checked={id === status.selected} disabled={busy} onChange={() => void request('select', id)} />
            {name}
          </label>
          <span className="faint">{status.online.includes(id) ? 'Connected' : 'Offline'}</span>
          <button disabled={busy} onClick={() => void request('revoke', id)}>
            Revoke
          </button>
        </div>
      ))}
      {status?.selected && status.online.includes(status.selected) && (
        <label className="check">
          <input type="checkbox" checked={status.control} disabled={busy} onChange={event => void request(event.target.checked ? 'on' : 'off', status.selected)} />
          Page control for the selected profile
        </label>
      )}
      <div className="row">
        <button disabled={!status || busy} onClick={() => void request(status?.enabled ? 'stop' : 'enable')}>
          {status?.enabled ? 'Stop access' : 'Enable browser access'}
        </button>
        {status?.enabled && <span className="faint">Stops all profiles and forgets approvals.</span>}
      </div>
      {(problem || status?.error) && (
        <p role="alert" className="error-text">
          {problem || status?.error}
        </p>
      )}
    </section>
  );
}
