import { useEffect, useRef, useState } from 'react';
import { nas } from './nas.ts';
import { checkSetup, loadModels, useStore } from './store.ts';

export function Readiness({ ready }: { ready: boolean }) {
  const checking = useStore(state => state.checkingSetup);
  const [status, setStatus] = useState<Record<string, string>>({});
  useEffect(() => {
    if (checking) return;
    const controller = new AbortController();
    void nas('readiness', '', {}, undefined, controller.signal)
      .then(r => r.json())
      .then(setStatus, () => {
        if (!controller.signal.aborted) setStatus({ 'Arkride server': 'Unable to check' });
      });
    return () => controller.abort();
  }, [checking]);
  return (
    <dl className="nas-readiness">
      {Object.entries({ ...status, 'AI provider': ready ? 'Models available' : 'Sign-in required' }).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProviderSetup() {
  const [provider, setProvider] = useState('openai');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const inApp = useStore(state => state.setup === 'ready');
  useEffect(() => () => active.current?.abort(), []);
  async function connect(key: string) {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (provider === 'github-copilot') {
        const response = await nas('device', '', {}, undefined, controller.signal);
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let text = '';
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += chunk.value;
          if (text.includes('\n')) setCode(text.split('\n')[0]);
        }
        if (!text.endsWith('done')) throw new Error('Device sign-in failed or expired. Try again or use an API key.');
      } else await nas('provider', '', { 'X-Provider': provider, 'X-Key': encodeURIComponent(key) }, undefined, controller.signal);
      setMessage('Saved in omp. Checking available models…');
      if (inApp) await loadModels(true);
      else await checkSetup(true);
      setMessage(inApp ? 'Saved in omp. Check the model picker for available models.' : 'Saved in omp. If no models appear, check the provider and key.');
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      setCode('');
      setBusy(false);
      active.current = null;
    }
  }
  return (
    <div className="nas-provider">
      <p>Localhost sign-in links cannot reach the NAS. Use a provider key or GitHub Copilot device sign-in instead.</p>
      <div className="row">
        <select disabled={busy} aria-label="Provider" value={provider} onChange={event => setProvider(event.target.value)}>
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic</option>
          <option value="google">Google Gemini</option>
          <option value="openrouter">OpenRouter</option>
          <option value="mistral">Mistral</option>
          <option value="groq">Groq</option>
          <option value="github-copilot">GitHub Copilot</option>
        </select>
        {provider === 'github-copilot' ? (
          <button type="button" onClick={() => (busy ? active.current?.abort() : void connect(''))}>
            {busy ? 'Cancel sign-in' : 'Start device sign-in'}
          </button>
        ) : (
          <KeyEntry busy={busy} connect={connect} key={provider} />
        )}
      </div>
      {code && (
        <p>
          Open{' '}
          <a href="https://github.com/login/device" target="_blank" rel="noreferrer">
            GitHub device activation
          </a>{' '}
          and enter <code>{code}</code>.
        </p>
      )}
      {message && <span role="status">{message}</span>}
      {error && (
        <span className="error-text" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
function KeyEntry({ busy, connect }: { busy: boolean; connect: (key: string) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input type="password" aria-label="API key" placeholder="API key" autoComplete="off" ref={input} disabled={busy} />
      <button
        className="primary"
        type="button"
        disabled={busy}
        onClick={() => {
          const key = input.current!.value;
          input.current!.value = '';
          void connect(key);
        }}
      >
        {busy ? 'Connecting…' : 'Save key'}
      </button>
    </>
  );
}
