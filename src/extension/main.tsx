import { type ReactNode, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { mount } from '../renderer/mount.tsx';
import { Bar } from './Bar.tsx';
import { connect, type Desktop, parseCode, RejectedError, returned } from './bridge.ts';
import { watchTabs } from './tabs.ts';
import * as tools from './tools.ts';
import { outdated, restart, savedDesktop } from './update.ts';
import './styles.css';

const root = createRoot(document.getElementById('root')!);
const bar = createRoot(document.getElementById('bar')!);

/** Opens the workspace, and leaves what the next page load needs to come back without a code. */
async function join(desktop: Desktop) {
  const { bridge, resume } = await connect(desktop, tools, updating => {
    bar.render(null);
    if (updating) void follow(desktop.port);
    else root.render(<Lost />);
  });
  void chrome.storage.session.set({ desktop: { port: desktop.port, token: resume } satisfies Desktop });
  window.arkride = { ...bridge, browser: watchTabs() };
  bar.render(<Bar />);
  mount(root);
}

/** The desktop is switching to a newer build. Loading this page again then gives the panel that came with it. */
async function follow(port: number) {
  root.render(
    <Card title="Updating Arkride…">
      <p className="faint" role="status">
        This panel updates and reconnects by itself once the new version is running.
      </p>
    </Card>,
  );
  if (await returned(port)) location.reload();
  else root.render(<Lost />);
}

async function forget() {
  await chrome.storage.session.remove('desktop');
  location.reload();
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="pairing">
      <section aria-labelledby="pairing-title">
        <div className="brand">
          <img src="icon.png" width="28" height="28" alt="" />
          Arkride
        </div>
        <h1 id="pairing-title">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function Lost() {
  return (
    <Card title="Desktop connection lost">
      <p className="faint">
        Start Arkride on this computer, then retry. If it was restarted or access was stopped, generate a new code under <strong>Settings → omp</strong>.
      </p>
      <div className="row">
        {/* A fresh page, so nothing of the earlier connection stays. */}
        <button className="primary" autoFocus onClick={() => location.reload()}>
          Retry
        </button>
        <button onClick={() => void forget()}>Use a new code</button>
      </div>
    </Card>
  );
}

function Restart({ desktop }: { desktop?: Desktop }) {
  return (
    <Card title="Restart the extension">
      <p className="faint">
        This update changes a part of the extension that the browser only loads on a restart. This panel closes; click the Arkride icon in the toolbar to open it again.
        {desktop && ' You stay paired.'}
      </p>
      <div className="row">
        <button className="primary" autoFocus onClick={() => void restart(desktop)}>
          Restart extension
        </button>
        <button onClick={() => void resume(desktop)}>Not now</button>
      </div>
    </Card>
  );
}

/** `unreachable`: a saved pairing got no answer. Stopping access or restarting the desktop ends it, so a code is asked for right away. */
function Pairing({ unreachable = false }: { unreachable?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const field = input.current!;
    const code = field.value;
    field.value = '';
    try {
      await join(parseCode(code));
    } catch (error) {
      setBusy(false);
      setError((error as Error).message);
      field.focus();
    }
  }

  return (
    <Card title={unreachable ? 'Cannot reach Arkride desktop' : 'Connect to Arkride desktop'}>
      <p className="faint" id="instructions">
        Open <strong>Settings → omp</strong> in Arkride on this computer and generate a new pairing code. Keep the desktop app running while you work here.
      </p>
      <form onSubmit={submit} autoComplete="off">
        <label htmlFor="code">Pairing code</label>
        <input id="code" ref={input} type="password" autoComplete="off" required autoFocus readOnly={busy} aria-describedby="instructions expiry" placeholder="Paste your code" />
        <span id="expiry" className="faint">
          Each code works once and expires in two minutes.
        </span>
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        {unreachable && (
          <button type="button" disabled={busy} onClick={() => location.reload()}>
            Retry without a code
          </button>
        )}
      </form>
    </Card>
  );
}

async function start() {
  await tools.init();
  const desktop = await savedDesktop();
  if (await outdated()) root.render(<Restart desktop={desktop} />);
  else await resume(desktop);
}

async function resume(desktop: Desktop | undefined) {
  if (!desktop) return root.render(<Pairing />);
  root.render(
    <Card title="Connecting…">
      <p className="faint" role="status">
        Joining Arkride on this computer.
      </p>
    </Card>,
  );
  try {
    await join(desktop);
  } catch (error) {
    if (!(error instanceof RejectedError)) return root.render(<Pairing unreachable />);
    await chrome.storage.session.remove('desktop');
    root.render(<Pairing />);
  }
}

void start();
