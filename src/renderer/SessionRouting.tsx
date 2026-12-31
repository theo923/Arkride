import { useId, useState } from 'react';
import { toggled } from '../shared/accountAccess.ts';
import { differsFromSettings, snapshotRouting } from '../shared/sessionRouting.ts';
import type { Assignment, SessionRouting } from '../shared/types.ts';
import { accountHint, identityText, isPreferred, PROVIDERS } from './accounts.ts';
import { AccountSwitches } from './AccountSwitches.tsx';
import { Icon } from './Icon.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { WEB } from './platform.ts';
import { applyModelSettings, changeFallback } from './sessionPicker.ts';
import { openSettings } from './Settings.tsx';
import { useStore } from './store.ts';
import './sessionRouting.css';

function RoutingFields({ routing, onChange }: { routing: SessionRouting; onChange: (routing: SessionRouting) => void }) {
  const quota = useStore(state => state.quota);
  const models = useStore(state => state.models);
  const { preferredAccounts, fallbackModels, disabledAccounts } = routing;
  const accounts = quota?.accounts ?? [];
  const providers = new Set([
    ...fallbackModels.map(entry => entry.model.split('/')[0]!),
    ...accounts.map(account => account.provider),
    ...Object.keys(preferredAccounts),
    ...Object.keys(disabledAccounts),
  ]);
  return (
    <>
      <strong>Session accounts and fallbacks</strong>
      <p className="faint">For the orchestrator and omp workers in this session.</p>
      {!quota && <p role="status">Loading accounts…</p>}
      {quota?.error && (
        <p role="alert" className="error-text">
          {quota.error}
        </p>
      )}
      {quota && !quota.error && !providers.size && <p className="faint">omp reports no signed-in accounts</p>}
      {[...providers].map(provider => {
        const name = PROVIDERS[provider] ?? provider;
        const siblings = accounts.filter(account => account.provider === provider);
        const identity = preferredAccounts[provider];
        const disabled = disabledAccounts[provider] ?? [];
        const matches = siblings.filter(account => isPreferred(account, identity));
        const value = !identity ? '' : matches.length === 1 ? matches[0]!.id : ':unlisted';
        const fallback = fallbackModels.find(entry => entry.model.startsWith(`${provider}/`));
        const offered = models?.filter(model => model.provider === provider) ?? [];
        const levels = offered.find(model => model.id === fallback?.model)?.thinking ?? [];
        return (
          <fieldset key={provider}>
            <legend>{name}</legend>
            {quota && (
              <AccountSwitches
                name={name}
                siblings={siblings}
                disabled={disabled}
                onToggle={(key, enabled, account) => {
                  const next = { ...routing, disabledAccounts: toggled(disabledAccounts, provider, key, enabled) };
                  if (!enabled && account && isPreferred(account, identity)) {
                    next.preferredAccounts = { ...preferredAccounts };
                    delete next.preferredAccounts[provider];
                  }
                  onChange(next);
                }}
              />
            )}
            <label>
              Preferred account
              <select
                aria-label={`${name} preferred account`}
                value={value}
                title={identity && identityText(identity)}
                onChange={event => {
                  const selected = siblings.find(account => account.id === event.target.value)?.identity;
                  const next = { ...preferredAccounts };
                  if (selected) next[provider] = selected;
                  else delete next[provider];
                  onChange({ ...routing, preferredAccounts: next });
                }}
              >
                <option value="">Automatic</option>
                {value === ':unlisted' && (
                  <option value=":unlisted" disabled>
                    Unavailable: {identityText(identity!)}
                  </option>
                )}
                {siblings.map(account => {
                  const off = account.key && disabled.includes(account.key);
                  return (
                    <option key={account.id} value={account.id} disabled={!account.identity || !!off}>
                      {accountHint(account, siblings)}
                      {off ? ' (off)' : !account.identity ? ' (cannot be told apart)' : ''}
                    </option>
                  );
                })}
              </select>
            </label>
            <div>
              Fallback model
              <ModelPicker
                label={`${name} fallback model`}
                value={fallback ?? { model: '', thinking: '' }}
                onChange={choice => onChange({ ...routing, fallbackModels: changeFallback(fallbackModels, provider, choice) })}
                allowDefault
                field={{ models: offered, none: 'None' }}
              />
            </div>
            {fallback && levels.length > 0 && (
              <label>
                Thinking
                <select
                  aria-label={`${name} fallback thinking`}
                  value={fallback.thinking}
                  onChange={event => onChange({ ...routing, fallbackModels: changeFallback(fallbackModels, provider, { ...fallback, thinking: event.target.value }) })}
                >
                  <option value="">Default</option>
                  {levels.map(level => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
            )}
          </fieldset>
        );
      })}
    </>
  );
}

export function SessionModels({ assignment, onChange, projectId, running }: { assignment: Assignment; onChange: (next: Assignment) => void; projectId?: string; running?: boolean }) {
  const settings = useStore(state => state.app!.settings);
  const access = { projectId, copy: assignment.isolated };
  const id = useId().replace(/[^\w-]/g, '');
  const [open, setOpen] = useState(false);
  return (
    <>
      <ModelPicker label="Orchestrator" value={assignment.planner} {...access} allowDefault onChange={planner => onChange({ ...assignment, planner })} />
      <ModelPicker
        multiple
        label="Workers"
        {...access}
        planner={assignment.planner}
        running={running}
        readOnly={assignment.approval === 'always-ask'}
        manageIsolated={WEB ? undefined : () => openSettings('isolated')}
        value={assignment.workers}
        onChange={workers => onChange({ ...assignment, workers })}
        off={!!assignment.workersOff}
        onOffChange={workersOff => onChange({ ...assignment, workersOff })}
      />
      <button type="button" className="icon-button" popoverTarget={id} style={{ anchorName: `--${id}` }} title="Session accounts and fallbacks" aria-label="Session accounts and fallbacks">
        <Icon name="account" />
      </button>
      <div
        id={id}
        className="popover session-routing"
        popover="auto"
        role="group"
        aria-label="Session accounts and fallbacks"
        style={{ positionAnchor: `--${id}` }}
        onToggle={event => setOpen(event.newState === 'open')}
      >
        {open && <RoutingFields routing={assignment.routing ?? snapshotRouting(settings)} onChange={routing => onChange({ ...assignment, routing })} />}
      </div>
      {differsFromSettings(assignment, settings) && (
        <button
          type="button"
          className="icon-button"
          aria-label="Apply Settings"
          title="Apply Settings to this session’s models, thinking, accounts and fallbacks"
          onClick={() => onChange(applyModelSettings(assignment, settings))}
        >
          <Icon name="undo" />
        </button>
      )}
    </>
  );
}
