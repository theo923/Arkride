import { useEffect, useState, type FormEvent } from 'react';
import type { Root } from 'react-dom/client';
import logo from '../../build/icon.png?inline';
import { connectSocket, RejectedError } from '../extension/bridge.ts';
import { mount } from './mount.tsx';

import { sessionKey } from './nas.ts';

function Login({ root, message }: { root: Root; message?: string }) {
  const [error, setError] = useState(message);
  const [busy, setBusy] = useState(false);
  const [claim, setClaim] = useState<boolean>();
  useEffect(() => {
    void fetch('/owner')
      .then(r => r.json())
      .then(setClaim, () => setError('Cannot check setup. Reload to retry.'));
  }, []);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/login', {
        method: 'POST',
        redirect: 'error',
        headers: { 'X-Password': encodeURIComponent(String(form.get('password'))), ...(claim ? { 'X-Setup-Code': String(form.get('code')).trim() } : {}) },
      });
      if (response.status === 401) return setError(claim ? 'Check the setup code or reload if already claimed.' : 'Incorrect owner password.');
      if (!response.ok) throw new Error();
      sessionStorage.setItem(sessionKey, await response.text());
      await startWeb(root);
    } catch {
      setError('Cannot reach Arkride. Check the server and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="web-login">
      <form onSubmit={login}>
        <img src={logo} width={52} height={52} alt="" />
        <h1>{claim ? 'Set up Arkride' : 'Sign in to Arkride'}</h1>
        {claim && (
          <>
            <p>
              In the Unraid file manager, open your private appdata folder, then <code>arkride/setup-code</code>. This code works once.
            </p>
            <label>
              Setup code
              <input name="code" required autoComplete="one-time-code" />
            </label>
          </>
        )}
        {claim !== undefined && (
          <label>
            {claim ? 'New owner password (14+ characters)' : 'Owner password'}
            <input type="password" name="password" required minLength={claim ? 14 : 1} maxLength={512} autoComplete={claim ? 'new-password' : 'current-password'} />
          </label>
        )}
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy || claim === undefined}>
          {busy ? 'Connecting…' : claim ? 'Create owner account' : 'Sign in'}
        </button>
        {claim === false && <p className="faint">Upgrading? Your existing owner password still works.</p>}
      </form>
    </main>
  );
}

export async function startWeb(root: Root) {
  const token = sessionStorage.getItem(sessionKey);
  if (!token) return root.render(<Login root={root} />);
  const disconnected = () =>
    root.render(
      <main className="web-login">
        <section>
          <h1>Disconnected from Arkride</h1>
          <p>Reconnect to see the latest session state.</p>
          <button className="primary" onClick={() => location.reload()}>
            Reconnect
          </button>
        </section>
      </main>,
    );
  try {
    const { bridge } = await connectSocket(new WebSocket(`wss://${location.host}/arkride`), token, disconnected);
    window.arkride = bridge;
    mount(root);
  } catch (error) {
    if (!(error instanceof RejectedError)) return disconnected();
    sessionStorage.removeItem(sessionKey);
    root.render(<Login root={root} message="Session expired. Sign in again." />);
  }
}
