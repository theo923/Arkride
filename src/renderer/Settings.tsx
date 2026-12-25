import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { WorkerLimit } from './WorkerLimit.tsx';
import type { AccountIdentity, ModelChoice, QuotaAccount, WebuiCatalog, WebuiSettings } from '../shared/types.ts';
import { withModel } from '../shared/webuiModel.ts';
import { accountHint, identityText, isPreferred, planName, PROVIDERS } from './accounts.ts';
import { BrowserAccess } from './BrowserAccess.tsx';
import { Icon } from './Icon.tsx';
import { McpSettings } from './McpSettings.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { WEB, WINDOWS } from './platform.ts';
import { errorText, loadModels, loadWebui, set, showWebui, useStore } from './store.ts';
import { WorkplaceChoice } from './WorkplaceChoice.tsx';

interface ChecksProps {
  legend: string;
  options: { id: string; name: string; description?: string }[];
  value: string[];
  onChange: (value: string[]) => void;
}

function Checks({ legend, options, value, onChange }: ChecksProps) {
  return (
    <fieldset>
      <legend>
        {legend} <span className="faint">· {value.length} selected</span>
      </legend>
      {options.length === 0 && !value.length && <p className="faint">None on this server</p>}
      {options.map(({ id, name, description }) => (
        <label key={id} className="check" title={description}>
          <input type="checkbox" checked={value.includes(id)} onChange={event => onChange(event.target.checked ? [...value, id] : value.filter(entry => entry !== id))} />
          {name}
        </label>
      ))}
      {value
        .filter(id => !options.some(option => option.id === id))
        .map(id => (
          <label key={id} className="check faint">
            <input type="checkbox" checked onChange={() => onChange(value.filter(entry => entry !== id))} />
            {id} (not listed)
          </label>
        ))}
    </fieldset>
  );
}

const TABS = [
  ['omp', 'omp'],
  ['accounts', 'Accounts'],
  ['assistant', 'Open WebUI'],
  ['mcp', 'MCP servers'],
] as const;
type Tab = (typeof TABS)[number][0];

/** The tab the next dialog opens on. */
let startTab: Tab = 'omp';

export function openSettings(tab: Tab) {
  startTab = tab;
  set({ settingsOpen: true });
}

/** Attributes that tie a panel to its tab; hidden ones stay mounted, so nothing typed is lost. */
const panel = (id: Tab, shown: Tab) => ({ role: 'tabpanel', id: `settings-${id}`, 'aria-labelledby': `settings-tab-${id}`, 'data-tab': id, hidden: id !== shown, className: 'settings-panel' });

/** The value of a saved account that no listed one, or more than one, matches. */
const UNLISTED = 'unlisted';

/** An account turned on or off here and not saved yet. `id` is what `setAccountEnabled` knows it by. */
interface Toggle {
  provider: string;
  key: string;
  id: string;
  enabled: boolean;
}

interface AccountsProps {
  /** By provider: the account to use first, or null for omp's own order. */
  chosen: Record<string, AccountIdentity | null>;
  onChange: (provider: string, identity: AccountIdentity | null) => void;
  /** By provider, the keys of the accounts turned off, with what is not saved yet. */
  off: Record<string, string[]>;
  onToggle: (toggle: Toggle) => void;
  fallbacks: ModelChoice[];
  onFallbacks: (fallbacks: ModelChoice[]) => void;
}

const labelOf = (account: QuotaAccount, siblings: QuotaAccount[]) => [planName(account.plan), accountHint(account, siblings)].filter(Boolean).join(' · ');

function Accounts({ chosen, onChange, off, onToggle, fallbacks, onFallbacks }: AccountsProps) {
  const quota = useStore(state => state.quota);
  const models = useStore(state => state.models);
  const accounts = quota?.accounts ?? [];
  const providers = [...new Set([...accounts.map(account => account.provider), ...Object.keys(chosen), ...Object.keys(off)])];
  /** At most one per provider, in the order the providers are shown; one for a provider not shown stays last. */
  const setFallback = (provider: string, choice: ModelChoice | null) => {
    const byProvider = new Map(fallbacks.map(entry => [entry.model.slice(0, entry.model.indexOf('/')), entry]));
    if (choice) byProvider.set(provider, choice);
    else byProvider.delete(provider);
    const order = [...new Set([...providers, ...byProvider.keys()])];
    onFallbacks(order.flatMap(name => byProvider.get(name) ?? []));
  };
  useEffect(() => {
    void loadModels(false);
  }, []);
  return (
    <>
      <details className="account-help">
        <summary>How account switching works</summary>
        <p>Changes apply on the next prompt once idle. Automatic lets omp choose. Account limits and model eligibility still apply.</p>
        <p>
          Switching an account off keeps it signed in to omp. To sign out, run <code>/logout</code> in omp.
        </p>
        <p>When a provider runs out of quota, Arkride uses another provider’s fallback model until the first recovers. If none have quota, keep Arkride open to resume at the first reset.</p>
      </details>
      {!quota && (
        <p className="faint" role="status">
          Loading accounts…
        </p>
      )}
      {quota?.error && (
        <p className="error-text" role="alert">
          Could not read the accounts: {quota.error}
        </p>
      )}
      {quota && !quota.error && !providers.length && <p className="faint">omp reports no signed-in accounts</p>}
      {providers.map(provider => {
        const siblings = accounts.filter(account => account.provider === provider);
        const identity = chosen[provider];
        const matches = siblings.filter(account => isPreferred(account, identity));
        const value = !identity ? '' : matches.length === 1 ? matches[0]!.id : UNLISTED;
        const name = PROVIDERS[provider] ?? provider;
        const disabled = off[provider] ?? [];
        const isOff = (account: QuotaAccount) => !!account.key && disabled.includes(account.key);
        const unlisted = quota ? disabled.filter(key => !siblings.some(account => account.key === key)) : [];
        const enabledCount = siblings.reduce((count, account) => count + Number(!isOff(account)), 0);
        const allOff = siblings.length > 0 ? !enabledCount : unlisted.length > 0;
        const fallback = fallbacks.find(entry => entry.model.startsWith(`${provider}/`));
        const offered = models?.filter(model => model.provider === provider) ?? [];
        const thinking = offered.find(model => model.id === fallback?.model)?.thinking ?? [];
        return (
          <section key={provider} className="account-provider" aria-label={name}>
            <h3 className="settings-heading">
              {name}
              {siblings.length > 0 && (
                <span className="faint">
                  {enabledCount} of {siblings.length} enabled
                </span>
              )}
            </h3>
            <div className="settings-group">
              {siblings.map(account => (
                <label key={account.id} className="check account-entry" data-enabled={!isOff(account)} title={account.identity && identityText(account.identity)}>
                  <Icon name="account" />
                  <span className="spacer">
                    {accountHint(account, siblings)}
                    {!account.key && <small>omp can’t distinguish this account, so it stays on.</small>}
                  </span>
                  {account.plan && <span className="settings-tag">{planName(account.plan)}</span>}
                  <input
                    type="checkbox"
                    role="switch"
                    className="settings-switch"
                    checked={!isOff(account)}
                    disabled={!account.key}
                    onChange={event => {
                      const enabled = event.target.checked;
                      onToggle({ provider, key: account.key!, id: account.id, enabled });
                      if (!enabled && isPreferred(account, identity)) onChange(provider, null);
                    }}
                  />
                </label>
              ))}
              {unlisted.map(key => (
                <label key={key} className="check account-entry" data-enabled="false">
                  <Icon name="account" />
                  <span className="spacer">
                    {key.split('|')[0]!.replace(/^\w+:/, '')} <small>Not listed by omp</small>
                  </span>
                  <input type="checkbox" role="switch" className="settings-switch" checked={false} onChange={() => onToggle({ provider, key, id: key, enabled: true })} />
                </label>
              ))}
              {allOff && (
                <p className="warn-text" role="status">
                  All {name} accounts are off. Requests will fail and Arkride won’t switch to {name}.
                </p>
              )}
              <div className="account-options">
                <label>
                  Preferred account
                  <select
                    value={value}
                    title={identity ? identityText(identity) : undefined}
                    onChange={event => onChange(provider, siblings.find(account => account.id === event.target.value)?.identity ?? null)}
                  >
                    <option value="">Automatic</option>
                    {value === UNLISTED && (
                      <option value={UNLISTED} disabled>
                        Saved account{quota ? ' (not available)' : ''}: {identity!.email ?? identity!.accountId ?? identity!.projectId ?? identity!.orgId}
                      </option>
                    )}
                    {siblings.map(account => (
                      <option key={account.id} value={account.id} disabled={!account.identity || isOff(account)}>
                        {labelOf(account, siblings)}
                        {!account.identity && ' (cannot be told apart)'}
                        {isOff(account) && ' (off)'}
                      </option>
                    ))}
                  </select>
                </label>
                {siblings.length > 0 && (
                  <div className="model-field">
                    Fallback model
                    <ModelPicker
                      label={`${name} fallback model`}
                      value={{ model: fallback?.model ?? '', thinking: '' }}
                      onChange={choice => setFallback(provider, choice.model ? choice : null)}
                      allowDefault
                      field={{ models: offered, none: 'None' }}
                    />
                  </div>
                )}
                {fallback && thinking.length > 0 && (
                  <label>
                    Thinking
                    <select value={fallback.thinking} onChange={event => setFallback(provider, { model: fallback.model, thinking: event.target.value })}>
                      <option value="">Default</option>
                      {thinking.map(level => (
                        <option key={level} value={level}>
                          {level}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </div>
          </section>
        );
      })}
    </>
  );
}

/** The model a merge session's orchestrator runs on. */
function MergeModel({ value = { model: '', thinking: '' }, onChange }: { value?: ModelChoice; onChange(value: ModelChoice): void }) {
  // Open WebUI models can only be workers.
  const models = useStore(state => state.models)?.filter(model => model.provider !== 'open-webui') ?? [];
  const thinking = models.find(model => model.id === value.model)?.thinking ?? [];
  return (
    <>
      <div className="account-options">
        <div className="model-field">
          Merge model
          <ModelPicker label="Merge model" value={value} onChange={onChange} allowDefault field={{ models, none: 'Same as new sessions' }} />
        </div>
        {thinking.length > 0 && (
          <label>
            Thinking
            <select value={value.thinking} onChange={event => onChange({ model: value.model, thinking: event.target.value })}>
              <option value="">Default</option>
              {thinking.map(level => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="faint">Used by the session that combines others, under “Finalize all changes” → “With an orchestrator”.</p>
    </>
  );
}

export function Settings() {
  const app = useStore(state => state.app)!;
  const dialog = useRef<HTMLDialogElement>(null);
  const initialSettings = useRef(app.settings);
  const [settings, setSettings] = useState(initialSettings.current);
  const [key, setKey] = useState('');
  const [editingConnection, setEditingConnection] = useState(false);
  /** The last Connect with an address or key not saved yet. */
  const [tried, setTried] = useState<{ url: string; key: string; catalog: WebuiCatalog | null; loading: boolean; error: string } | null>(null);
  const attempts = useRef(0);
  const sharedCatalog = useStore(state => state.webui);
  const sharedError = useStore(state => state.webuiError);
  const sharedLoading = useStore(state => state.webuiLoading);
  const [tab, setTab] = useState<Tab>(startTab);
  /** Accounts chosen here and not saved yet. */
  const [picks, setPicks] = useState<Record<string, AccountIdentity | null>>({});
  /** Accounts turned on or off here and not saved yet, by provider and key. */
  const [toggles, setToggles] = useState<Record<string, Toggle>>({});
  const [saving, setSaving] = useState(false);
  /** Set at once, unlike `saving`: a second submit can arrive before the next render. */
  const busy = useRef(false);
  const [saveProblem, setSaveProblem] = useState('');
  const saved = app.settings.preferredAccounts ?? {};
  const quotaAccounts = useStore(state => state.quota)?.accounts ?? [];
  const savedOff = app.settings.disabledAccounts ?? {};
  const off = { ...savedOff };
  for (const { provider, key, enabled } of Object.values(toggles)) {
    const others = (off[provider] ?? []).filter(entry => entry !== key);
    off[provider] = enabled ? others : [...others, key];
  }
  const { webui } = settings;
  const hasKey = key !== '' || app.hasWebuiKey;
  const mcpOnly = tab === 'mcp' && settings === initialSettings.current && !key && !Object.keys(picks).length && !Object.keys(toggles).length;

  /** Whether the fields still name what the shared list was read with. */
  const unchanged = webui.url === app.settings.webui.url && !key;
  // What was read with another address or key says nothing about these.
  const connection = unchanged ? { catalog: sharedCatalog, loading: sharedLoading, error: sharedError } : tried?.url === webui.url && tried.key === key ? tried : null;
  const catalog = connection?.catalog ?? null;
  const model = catalog?.models.find(entry => entry.id === webui.model);
  const showConnection = editingConnection || !catalog;
  const connecting = connection?.loading ?? false;
  const problem = connection?.error ?? '';

  const setWebui = (change: Partial<WebuiSettings>) => setSettings(current => ({ ...current, webui: { ...current.webui, ...change } }));
  /** Reads with what is typed. Unsaved, the result stays in the form. */
  const read = async () => {
    if (unchanged) return loadWebui();
    const attempt = ++attempts.current;
    const typed = { url: webui.url, key, catalog: null, loading: false, error: '' };
    setTried({ ...typed, loading: true });
    try {
      const found = await window.arkride.call('webuiCatalog', webui, key);
      if (attempt !== attempts.current) return null;
      setTried({ ...typed, catalog: found });
      return found;
    } catch (error) {
      if (attempt === attempts.current) setTried({ ...typed, error: errorText(error) });
      return null;
    }
  };
  const connect = async () => {
    const found = await read();
    if (!found) return;
    setEditingConnection(false);
    // Only the form: nothing is kept until Save.
    const first = found.models.find(model => model.toolIds.length);
    if (first) setSettings(current => (current.webui.model ? current : { ...current, webui: withModel(current.webui, first.id, found) }));
  };
  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSaveProblem('');
    try {
      // Only what differs from the saved choice is written, so a retry repeats nothing.
      // First, so that an account turned back on can be preferred below.
      for (const { provider, key, id, enabled } of Object.values(toggles)) {
        if (enabled !== !!savedOff[provider]?.includes(key)) continue;
        await window.arkride.call('setAccountEnabled', provider, enabled ? key : id, enabled);
      }
      for (const [provider, identity] of Object.entries(picks)) {
        const was = saved[provider];
        if (!identity) {
          if (was) await window.arkride.call('preferAccount', provider, null);
          continue;
        }
        const siblings = quotaAccounts.filter(entry => entry.provider === provider);
        const [account, ...others] = siblings.filter(entry => isPreferred(entry, identity));
        if (!account || others.length) throw new Error(`The chosen ${PROVIDERS[provider] ?? provider} account can no longer be told apart`);
        const current = siblings.filter(entry => isPreferred(entry, was));
        if (current.length !== 1 || current[0] !== account) await window.arkride.call('preferAccount', provider, account.id);
      }
      await window.arkride.call('saveSettings', settings, key);
      dialog.current?.close();
      // The pickers hold the lists read before.
      void loadModels(false);
      if (!webui.url) showWebui(null);
      else if (tried?.catalog && tried.url === webui.url && tried.key === key) showWebui(tried.catalog);
      else if (!unchanged) {
        showWebui(null);
        void loadWebui();
      } else if (!sharedCatalog && !sharedLoading) void loadWebui();
    } catch (error) {
      setSaveProblem(errorText(error));
      setSaving(false);
      busy.current = false;
    }
  };
  const onTabKey = (event: KeyboardEvent<HTMLElement>) => {
    const at = TABS.findIndex(([id]) => id === tab);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = (to + TABS.length) % TABS.length;
    setTab(TABS[next]![0]);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };
  useEffect(() => {
    dialog.current!.showModal();
    dialog.current!.querySelector<HTMLElement>('[role=tab][aria-selected=true]')!.focus();
    // A saved connection needs no click: what was not read yet, or failed, is read now.
    if (!sharedCatalog && !sharedLoading) void loadWebui();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={tab === 'omp' ? 'settings' : 'settings settings-wide'}
      aria-labelledby="settings-title"
      onCancel={event => saving && event.preventDefault()}
      onClose={() => {
        startTab = 'omp';
        set({ settingsOpen: false });
      }}
    >
      <form
        method="dialog"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
        onInvalidCapture={event => {
          // The browser cannot point at a field in a hidden panel: show the first one's before it tries.
          const field = event.target as HTMLElement;
          if (field !== event.currentTarget.querySelector(':is(input, select, textarea):invalid')) return;
          flushSync(() => setTab(field.closest<HTMLElement>('[role=tabpanel]')!.dataset.tab as Tab));
        }}
      >
        <header>
          <h2 id="settings-title">Settings</h2>
          <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKey}>
            {TABS.map(([id, label]) => (
              <button key={id} type="button" role="tab" id={`settings-tab-${id}`} aria-controls={`settings-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
        </header>

        <div className="settings-body">
          <div {...panel('omp', tab)}>
            {window.arkride.browserAccess && tab === 'omp' && <BrowserAccess access={window.arkride.browserAccess} />}
            {!WEB && (
              <>
                <label className="check">
                  <input type="checkbox" checked={settings.updateExtension !== false} onChange={event => setSettings({ ...settings, updateExtension: event.target.checked })} />
                  Update the browser extension with Arkride
                </label>
                <p className="faint">After an update, open side panels load the new version and reconnect by themselves. When off, they need a new code.</p>
              </>
            )}
            <label>
              Path to {!WEB && WINDOWS ? 'omp.exe' : 'omp'}
              <input type="text" placeholder="Found automatically" value={settings.ompPath} onChange={event => setSettings({ ...settings, ompPath: event.target.value.trim() })} />
            </label>
            <p className="faint">The path applies when a session next starts.</p>
            <WorkplaceChoice value={!!settings.defaults.isolated} onChange={isolated => setSettings({ ...settings, defaults: { ...settings.defaults, isolated } })} />
            <WorkerLimit value={settings.maxWorkers} onChange={maxWorkers => setSettings({ ...settings, maxWorkers })} />
            <p className="faint">A running session takes a changed limit once its current work is done.</p>
            <MergeModel value={settings.mergeModel} onChange={mergeModel => setSettings({ ...settings, mergeModel })} />
            <label>
              Check in on a worker every (thousand tokens)
              <input
                type="number"
                min={0}
                step="any"
                required
                value={settings.workerTokenCheck / 1000}
                onChange={event => setSettings({ ...settings, workerTokenCheck: Math.round((event.target.valueAsNumber || 0) * 1000) })}
              />
            </label>
            <p className="faint">The worker is told to wrap up or report back. It is never stopped. 0 turns this off. Applies when a session next starts.</p>
            <label>
              Progress report every (minutes)
              <input
                type="number"
                min={0}
                max={1440}
                step={1}
                required
                value={settings.progressReportMinutes}
                onChange={event => setSettings({ ...settings, progressReportMinutes: event.target.valueAsNumber || 0 })}
              />
            </label>
            <p className="faint">While the orchestrator works on a long prompt, it reports its progress this often (0–1440 minutes, 0 is off). Every report uses an additional model call.</p>
            <label className="check">
              <input type="checkbox" checked={settings.showProgressBars !== false} onChange={event => setSettings({ ...settings, showProgressBars: event.target.checked })} />
              Show progress bars
            </label>
            <p className="faint">Progress is an estimate. It may go down as more work is discovered.</p>
            {!WEB && (
              <>
                <label className="check">
                  <input type="checkbox" checked={settings.desktopNotifications !== false} onChange={event => setSettings({ ...settings, desktopNotifications: event.target.checked })} />
                  Show desktop notifications
                </label>
                <p className="faint">Tells you when a session needs you or work finishes while you are elsewhere.</p>
                <label className="check">
                  <input type="checkbox" checked={settings.companion === true} onChange={event => setSettings({ ...settings, companion: event.target.checked })} />
                  Show the desktop companion
                </label>
                <p className="faint">A small creature that stays above your other windows and shows what sessions are doing. Click it to open Arkride.</p>
                <label className="check">
                  <input type="checkbox" checked={settings.orbit === true} onChange={event => setSettings({ ...settings, orbit: event.target.checked })} />
                  Let Orbit use these sessions
                </label>
                <p className="faint">Orbit on this computer lists them on your paired iPhone, where you can read them, send messages, answer questions and switch models.</p>
              </>
            )}
          </div>

          <div {...panel('accounts', tab)}>
            <Accounts
              chosen={{ ...saved, ...picks }}
              onChange={(provider, identity) => setPicks(current => ({ ...current, [provider]: identity }))}
              off={off}
              onToggle={toggle => setToggles(current => ({ ...current, [`${toggle.provider}\n${toggle.key}`]: toggle }))}
              fallbacks={settings.fallbackModels ?? []}
              onFallbacks={fallbackModels => setSettings(current => ({ ...current, fallbackModels }))}
            />
          </div>

          <div {...panel('assistant', tab)}>
            <div className="settings-group">
              <div className="webui-server">
                <Icon name="plug" />
                <div className="spacer">
                  <strong className="ellipsis" title={webui.url}>
                    {webui.url || 'Connect to Open WebUI'}
                  </strong>
                  <p role="status" className={catalog && !connecting ? 'ok-text' : 'faint'}>
                    {connecting
                      ? 'Connecting…'
                      : problem
                        ? 'Connection failed'
                        : catalog
                          ? `Connected · ${catalog.models.length} ${catalog.models.length === 1 ? 'model' : 'models'}`
                          : 'Not connected'}
                  </p>
                </div>
                {catalog && (
                  <button type="button" onClick={() => setEditingConnection(!editingConnection)} aria-expanded={editingConnection}>
                    <Icon name="edit" /> {editingConnection ? 'Hide' : 'Edit connection'}
                  </button>
                )}
              </div>
              {showConnection && (
                <div className="webui-connection">
                  <label>
                    Server address
                    <input type="url" placeholder="http://localhost:3000" value={webui.url} onChange={event => setWebui({ url: event.target.value.trim() })} readOnly={connecting} />
                  </label>
                  <label>
                    API key
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder={app.hasWebuiKey ? 'Saved. Type to replace it' : 'sk-…'}
                      value={key}
                      onChange={event => setKey(event.target.value.trim())}
                      readOnly={connecting}
                    />
                  </label>
                  <button type="button" onClick={() => void connect()} disabled={!webui.url || !hasKey || connecting}>
                    {connecting ? 'Connecting…' : catalog ? 'Refresh' : 'Connect'}
                  </button>
                  {app.webuiKeyUnreadable && !key && (
                    <p className="warn-text" role="status">
                      The saved key cannot be read on this computer. Enter it again.
                    </p>
                  )}
                  {app.hasWebuiKey && !key && webui.url && !unchanged && <p className="warn-text">Connecting or saving will send your saved API key to this address.</p>}
                  {problem && (
                    <p className="error-text" role="alert">
                      {problem}
                    </p>
                  )}
                </div>
              )}
            </div>
            <p className="faint webui-note">The orchestrator can send tasks to this assistant. Only you see its replies in the worker pane.</p>
            <div className="settings-group">
              <div className="webui-options">
                <label>
                  Assistant model
                  <select value={webui.model} disabled={!catalog && !webui.model} onChange={event => setWebui(withModel(webui, event.target.value, catalog))}>
                    <option value="">Off</option>
                    {webui.model && !model && (
                      <option value={webui.model}>
                        {webui.model}
                        {catalog ? ' (not on this server)' : ''}
                      </option>
                    )}
                    {catalog?.models.map(entry => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Tool approval
                  <select value={webui.approval} onChange={event => setWebui({ approval: event.target.value as WebuiSettings['approval'] })}>
                    <option value="ask">Ask me first</option>
                    <option value="full">Run without asking</option>
                  </select>
                </label>
              </div>
              <label className="check webui-search">
                <Icon name="globe" />
                <span className="spacer">Web search</span>
                <input className="settings-switch" type="checkbox" role="switch" checked={webui.webSearch} onChange={event => setWebui({ webSearch: event.target.checked })} />
              </label>
            </div>
            {catalog && (
              <div className="webui-options">
                <Checks legend="Tools" options={catalog.tools} value={webui.toolIds} onChange={toolIds => setWebui({ toolIds })} />
                <Checks legend="Knowledge" options={catalog.knowledge} value={webui.knowledgeIds} onChange={knowledgeIds => setWebui({ knowledgeIds })} />
              </div>
            )}
            {model && model.knowledge.length > 0 && (
              <p className="faint webui-note">
                Included with {model.name}: {model.knowledge.join(', ')}
              </p>
            )}
            {!catalog && webui.model && <p className="faint">Connect to choose another model and manage tools and knowledge.</p>}
            {!webui.model && (webui.toolIds.length > 0 || webui.knowledgeIds.length > 0) && (
              <p className="warn-text" role="status">
                Choose a model to use the selected tools and knowledge.
              </p>
            )}
          </div>

          <div {...panel('mcp', tab)}>
            <McpSettings />
          </div>
        </div>

        <footer className="dialog-actions">
          {saveProblem && (
            <p className="error-text" role="alert">
              {saveProblem}
            </p>
          )}
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>
            {mcpOnly ? 'Done' : 'Cancel'}
          </button>
          {!mcpOnly && (
            <button className="primary" disabled={saving}>
              {saving ? 'Saving…' : tab === 'mcp' ? 'Save other settings' : 'Save'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
