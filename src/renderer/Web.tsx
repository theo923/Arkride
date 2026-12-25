import { useState, type FormEvent } from 'react';
import type { Root } from 'react-dom/client';
import logo from '../../build/icon.png?inline';
import { connectSocket, RejectedError } from '../extension/bridge.ts';
import { mount } from './mount.tsx';

const sessionKey = 'arkride-session';

function Login({ root, message }: { root: Root; message?: string }) {
  const [error, setError] = useState(message);
  const [busy, setBusy] = useState(false);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/login', { method: 'POST', headers: { Authorization: `Bearer ${password}` } });
      if (response.status === 401) return setError('Incorrect owner password.');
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
        <h1>Sign in to Arkride</h1>
        <label>
          Owner password
          <input type="password" name="password" required autoComplete="current-password" />
        </label>
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? 'Connecting…' : 'Sign in'}
        </button>
        <details>
          <summary>Where is my password?</summary>
          <p>Run this in the Unraid terminal:</p>
          <code>docker exec Arkride cat /config/arkride/owner-password</code>
        </details>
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
