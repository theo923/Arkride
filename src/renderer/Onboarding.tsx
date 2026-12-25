import { type ReactNode, useEffect, useState } from 'react';
import logo from '../../build/icon.png?inline';
import { installCommand, type SetupState } from '../shared/types.ts';
import { WEB, WINDOWS } from './platform.ts';
import { call, checkSetup, enterApp, useStore } from './store.ts';
import { WorkerLimit } from './WorkerLimit.tsx';
import { WorkplaceChoice } from './WorkplaceChoice.tsx';

const INSTALL = installCommand(WINDOWS);

function Step({ number, title, state, children }: { number: number; title: string; state: 'done' | 'current' | 'pending'; children: ReactNode }) {
  return (
    <li data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
      <div className="row">
        <h2>
          {number}. {title}
        </h2>
        <span className="step-state">{state === 'done' ? 'Done' : state === 'current' ? 'To do' : `After step ${number - 1}`}</span>
      </div>
      {state === 'current' && children}
    </li>
  );
}

/** Shown in place of the app until omp is installed and has a model to run, then once more for the worker limit. */
export function Onboarding({ setup }: { setup: Exclude<SetupState, 'ready'> | 'workers' }) {
  const checking = useStore(state => state.checkingSetup);
  const settings = useStore(state => state.app!.settings);
  const { ompPath } = settings;
  const [copied, setCopied] = useState(false);
  const install = setup === 'install';
  const workers = setup === 'workers';

  useEffect(() => {
    const check = () => void checkSetup(true);
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);

  return (
    <div className="onboarding">
      <header />
      <main>
        <div className="onboarding-body">
          <img src={logo} alt="" width={56} height={56} />
          <h1>Set up Arkride</h1>
          <p className="faint">
            {WEB
              ? 'Arkride runs omp on your server. Every browser signed in here shares its projects and sessions.'
              : 'Arkride runs its agents with omp, a coding agent on your computer. Setup takes three steps, and you can change your choices later in Settings.'}
          </p>
          <div className="onboarding-choice">
            <WorkplaceChoice value={!!settings.defaults.isolated} onChange={isolated => void call('saveSettings', { ...settings, defaults: { ...settings.defaults, isolated } }, '')} />
          </div>
          <ol>
            <Step number={1} title="Install omp" state={install ? 'current' : 'done'}>
              {WEB ? (
                <p>omp is missing. Check the container image and the omp path in Settings.</p>
              ) : (
                <>
                  <p>Run this in {WINDOWS ? 'PowerShell' : 'Terminal'}, or let Arkride open a window that runs it.</p>
                  <div className="row command">
                    <code>{INSTALL}</code>
                    <button onClick={() => void navigator.clipboard.writeText(INSTALL).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
                  </div>
                  <div className="row">
                    <button className="primary" onClick={() => void call('installOmp')}>
                      Install omp
                    </button>
                    <button onClick={() => void call('pickOmp').then(() => checkSetup(true))}>I already have {WINDOWS ? 'omp.exe' : 'omp'}</button>
                  </div>
                  {ompPath && <p className="faint">Settings point to {ompPath}, where there is no omp.</p>}
                </>
              )}
            </Step>
            <Step number={2} title="Connect a model provider" state={install ? 'pending' : workers ? 'done' : 'current'}>
              {WEB ? (
                <>
                  <p>Run this in the Unraid terminal, then select Check again. Use an API key or device sign-in.</p>
                  <div className="row command">
                    <code>docker exec -it Arkride arkride-login</code>
                  </div>
                </>
              ) : (
                <>
                  <p>Sign in to a provider in the window that opens, then close it.</p>
                  <div className="row">
                    <button className="primary" onClick={() => void call('signIn')}>
                      Sign in
                    </button>
                  </div>
                </>
              )}
            </Step>
            <Step number={3} title="Choose how many workers" state={workers ? 'current' : 'pending'}>
              <WorkerLimit value={settings.maxWorkers} onChange={maxWorkers => void call('saveSettings', { ...settings, maxWorkers }, '')} />
              <div className="row">
                <button className="primary" onClick={enterApp}>
                  Start using Arkride
                </button>
              </div>
            </Step>
          </ol>
          {!workers && (
            <div className="row">
              <button onClick={() => void checkSetup(true)} disabled={checking}>
                {checking ? 'Checking' : 'Check again'}
              </button>
              <button className="link" onClick={enterApp}>
                Skip for now
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
