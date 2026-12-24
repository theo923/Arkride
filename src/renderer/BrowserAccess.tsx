import { useEffect, useRef, useState } from 'react';
import type { Bridge, BrowserStatus } from '../main/preload.ts';
import { errorText } from './store.ts';

type Access = NonNullable<Bridge['browserAccess']>;

export function BrowserAccess({ access }: { access: Access }) {
  const [status, setStatus] = useState<BrowserStatus>();
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef(0);
  const pending = useRef(false);

  async function request(action: Parameters<Access>[0]) {
    if (pending.current && action === 'status') return;
    const id = ++current.current;
    pending.current = true;
    if (action !== 'status') {
      setBusy(true);
      setProblem('');
      setCopied(false);
    }
    try {
      const result = await access(action);
      if (id === current.current) setStatus(result);
    } catch (error) {
      if (id === current.current) {
        setStatus(undefined);
        setProblem(errorText(error));
      }
    } finally {
      if (id === current.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    void request('status');
    const timer = setInterval(() => void request('status'), 1000);
    return () => clearInterval(timer);
  }, []);

  const seconds = Math.ceil(((status?.expiresAt ?? 0) - Date.now()) / 1000);
  const code = seconds > 0 && !busy ? status?.code : undefined;
  const count = status?.connected;
  return (
    <section aria-label="Browser extension">
      <div className="row">
        <strong>Browser extension</strong>
        <span role="status" className={count ? 'ok-text' : 'faint'}>
          {count === undefined ? 'Checking access…' : count ? `${count} ${count === 1 ? 'panel' : 'panels'} connected` : 'No panels connected'}
        </span>
      </div>
      <p className="faint">
        Open the Arkride side panel in Chrome or Edge on this computer and paste a one-time code. The panel gets full access to this workspace, and, once you turn on Page control there, the
        orchestrator can see and control your open tabs through it. Pairing lasts until you choose Stop access or Arkride closes, except for an update. Never share the code.
      </p>
      {code && (
        <div className="row">
          <input aria-label="One-time code" type="text" readOnly value={code} onFocus={event => event.target.select()} style={{ flex: 1, minWidth: 0 }} />
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(code).then(
                () => setCopied(true),
                () => setProblem('Select the code and copy it manually.'),
              )
            }
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <span className="faint">Expires in {seconds}s</span>
        </div>
      )}
      <div className="row">
        <button type="button" disabled={busy} onClick={() => void request('pair')}>
          {code ? 'Replace code' : 'Generate code'}
        </button>
        <button type="button" disabled={busy} onClick={() => void request('stop')}>
          Stop access
        </button>
        <span className="faint">Applies immediately, no Save needed.</span>
      </div>
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
