import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ISOLATED_PROVIDER, isolatedModel } from '../shared/isolated.ts';
import type { ModelChoice, ModelInfo } from '../shared/types.ts';
import { withModel } from '../shared/webuiModel.ts';
import { Icon } from './Icon.tsx';
import { providerName } from './providerNames.ts';
import { call, loadModels, loadWebui, useStore } from './store.ts';
import { WorkerLimit } from './WorkerLimit.tsx';

type PickerProps = { label: string; projectId?: string; copy?: boolean } & (
  | {
      multiple?: false;
      value: ModelChoice;
      onChange: (value: ModelChoice) => void;
      /** Offers "omp default" or the field's empty choice. */
      allowDefault: boolean;
      /**
       * A form field: offers only `models`, names the choice of none `none`, and leaves the thinking level to the form.
       */
      field?: { models: ModelInfo[]; none: string };
    }
  | {
      multiple: true;
      planner: ModelChoice;
      running?: boolean;
      readOnly: boolean;
      manageIsolated?: () => void;
      value: ModelChoice[];
      onChange: (value: ModelChoice[]) => void;
      /** No workers: the orchestrator does all the work; `value` is kept. */
      off: boolean;
      onOffChange: (off: boolean) => void;
    }
);

const perToken = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 15 });
const CHOSEN = '[aria-pressed=true], [aria-checked=true]';
/** The button to focus in a pane: its chosen one, else its first. */
const entry = (pane: HTMLElement) => pane.querySelector<HTMLElement>(CHOSEN) ?? pane.querySelector('button');

/** Open WebUI's place among the providers; no omp provider can have this id. */
const WEBUI = ':webui';

export function ModelPicker(props: PickerProps) {
  const { label, projectId, copy } = props;
  const off = !!props.multiple && props.off;
  const inherited = props.multiple && ISOLATED_PROVIDER.test(props.planner.model) ? props.planner : undefined;
  const showModels = !off && !inherited;
  /** Inherited workers leave the session’s omp choices untouched. */
  const selected = inherited ? [inherited] : props.multiple ? props.value : props.value.model ? [props.value] : [];
  const field = props.multiple ? undefined : props.field;
  const loaded = useStore(state => state.models);
  const models = loaded && (field?.models ?? loaded);
  const modelsError = useStore(state => state.modelsError);
  const app = useStore(state => state.app)!;
  const catalog = useStore(state => state.webui);
  const webuiError = useStore(state => state.webuiError);
  const webuiLoading = useStore(state => state.webuiLoading);
  const { webui } = app.settings;
  const hasWebui = !field && !inherited && !!webui.url && app.hasWebuiKey;
  /** The Open WebUI model in use as a worker, or ''. */
  const webuiModel = props.multiple && hasWebui ? webui.model : '';
  const webuiName = catalog?.models.find(model => model.id === webuiModel)?.name ?? webuiModel;
  const id = useId().replace(/[^\w-]/g, '');
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const offBox = useRef<HTMLButtonElement>(null);
  const providerPane = useRef<HTMLDivElement>(null);
  const modelPane = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  /** The provider clicked; null shows the current model's, or every match while searching. */
  const [picked, setPicked] = useState<string | null>(null);
  const inUse = selected[0]?.model;
  const profiles = useMemo(() => new Map(app.isolatedProviders?.filter(entry => entry.projectId === projectId).map(entry => [isolatedModel(entry.id), entry])), [app.isolatedProviders, projectId]);
  const groupName = (provider: string) => (profiles.has(provider) ? `${profiles.get(provider)!.name} (isolated)` : provider === WEBUI ? 'Open WebUI' : providerName(provider));
  const byId = (id: string): ModelInfo | undefined => {
    const profile = profiles.get(id);
    return profile ? { id, provider: id, name: profile.modelName, thinking: [] } : models?.find(model => model.id === id);
  };
  const chosen = inUse ? byId(inUse) : undefined;
  const nameOf = (id: string) => (profiles.has(id) ? `${groupName(id)} · ${profiles.get(id)!.modelName}` : ISOLATED_PROVIDER.test(id) ? 'Unavailable isolated model' : (byId(id)?.name ?? id));
  const isChosen = (id: string) => (props.multiple ? selected.some(choice => choice.model === id) : inUse === id);
  const allowDefault = props.multiple || props.allowDefault;

  // Session-only choices stay separate from omp, even while its list loads.
  const groups = useMemo(() => {
    if (!open || !showModels) return new Map<string, ModelInfo[]>();
    const words = query.toLowerCase().split(/\s+/);
    const has = (text: string) => words.every(word => text.toLowerCase().includes(word));
    const matches = (model: ModelInfo) => has(`${model.id} ${model.name} ${groupName(model.provider)}`);
    const providers = new Map<string, ModelInfo[]>();
    for (const [id, profile] of profiles) if (has(`${groupName(id)} ${profile.modelName} ${profile.model}`)) providers.set(id, [byId(id)!]);
    for (const model of models ?? []) {
      if (ISOLATED_PROVIDER.test(model.provider) || ISOLATED_PROVIDER.test(model.id) || !matches(model)) continue;
      const group = providers.get(model.provider);
      if (group) group.push(model);
      else providers.set(model.provider, [model]);
    }
    if (!hasWebui) return providers;
    const served = (catalog?.models ?? []).map(({ id, name }) => ({ id, name, provider: WEBUI, thinking: [] }));
    if (catalog && webuiModel && !served.some(model => model.id === webuiModel)) {
      served.push({ id: webuiModel, name: `${webuiModel} (not on this server)`, provider: WEBUI, thinking: [] });
    }
    const found = served.filter(matches);
    return found.length || has(groupName(WEBUI)) ? new Map([[WEBUI, found], ...providers]) : providers;
  }, [open, showModels, models, query, hasWebui, catalog, webuiModel, profiles]);
  const firstOmp = [...groups.keys()].find(provider => provider !== WEBUI && !profiles.has(provider));
  const fallback = query ? null : chosen && groups.has(chosen.provider) ? chosen.provider : webuiModel ? WEBUI : (firstOmp ?? groups.keys().next().value ?? null);
  const shown = picked !== null && groups.has(picked) ? picked : fallback;

  useLayoutEffect(() => {
    if (open) providerPane.current?.querySelector(CHOSEN)?.scrollIntoView({ block: 'center' });
  }, [open, off, loaded]);

  // Even with an older selection, open at the newest model. Do not jump when checking another worker.
  useLayoutEffect(() => {
    if (modelPane.current) modelPane.current.scrollTop = 0;
  }, [open, shown, query, loaded]);

  const pick = (model: string) => {
    if (!props.multiple) props.onChange({ model, thinking: '' });
    else if (!model) props.onChange([]);
    else {
      setPicked(shown); // Unchecking the first model must not switch the provider in view.
      props.onChange(isChosen(model) ? selected.filter(choice => choice.model !== model) : [...selected, { model, thinking: '' }]);
      return; // Stays open for the next one.
    }
    panel.current?.hidePopover();
  };

  /** Open WebUI's model is an app setting, never part of `value`: omp does not hear of it. One is on at a time. */
  const toggleWebui = (model: string) => {
    setPicked(shown); // As above: unchecking must not switch the provider in view.
    void call('saveSettings', { ...app.settings, webui: withModel(webui, model === webui.model ? '' : model, catalog) }, '');
  };

  const setThinking = (model: string, thinking: string) => {
    if (!props.multiple) props.onChange({ model, thinking });
    else props.onChange(selected.map(choice => (choice.model === model ? { model, thinking } : choice)));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    // A thinking level's open menu takes its own keys; Esc closes it alone.
    if (event.target instanceof HTMLOptionElement) return;
    // A search field would take the first Esc to clear itself.
    if (key === 'Escape') {
      event.preventDefault();
      panel.current!.hidePopover();
      return;
    }
    if (!showModels) return; // No search field or panes to move between.
    const target = event.target as HTMLElement;
    const panes = [providerPane.current!, modelPane.current!];
    const pane = panes.find(element => element.contains(target));
    let next: HTMLElement | null | undefined;
    if (target === search.current) {
      if (key === 'ArrowDown' || key === 'Enter') next = panes[1]!.querySelector('button');
      else return;
    } else if (!pane) return;
    else if (key === 'ArrowUp' || key === 'ArrowDown') {
      const buttons = [...pane.querySelectorAll('button')];
      next = buttons[(buttons.indexOf(target as HTMLButtonElement) + (key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length];
    } else if (key === 'ArrowLeft') next = entry(panes[0]!);
    else if (key === 'ArrowRight') next = panes[1]!.querySelector('button');
    else return;
    event.preventDefault();
    if (!next) return;
    next.focus();
    // In the search field Enter takes the model; moving through providers shows each one's models.
    if (key === 'Enter' || (panes[0]!.contains(next) && (key === 'ArrowUp' || key === 'ArrowDown'))) next.click();
  };

  const modelButton = (model: ModelInfo) => (
    <button
      type="button"
      key={model.id}
      className="model"
      {...(props.multiple ? { role: 'checkbox', 'aria-checked': isChosen(model.id) } : { 'aria-pressed': isChosen(model.id) })}
      disabled={profiles.has(model.id) && copy}
      onClick={() => pick(model.id)}
    >
      <span className="model-details">
        <span className="model-heading">
          <span>{model.name}</span>
          {model.date && (
            <time className="faint" dateTime={model.date} title="Release or update date from Models.dev">
              {model.date}
            </time>
          )}
        </span>
        <span className="model-price faint" title={model.cost && `Base price per token: ${perToken.format(model.cost.input / 1e6)} input, ${perToken.format(model.cost.output / 1e6)} output`}>
          {model.cost ? `$${model.cost.input} in · $${model.cost.output} out / 1M tokens` : 'Price unavailable'}
        </span>
      </span>
    </button>
  );

  const paneOf = (provider: string, entries: ModelInfo[]) => {
    const profile = profiles.get(provider);
    if (profile)
      return (
        <>
          <p className="faint">
            {props.multiple
              ? 'The omp orchestrator sends a text task and receives only the status. No MCP access.'
              : 'Each message starts fresh with text only. If enabled, workers use this same model and return results to this orchestrator.'}{' '}
            Provider charges may apply.
          </p>
          {props.multiple && (
            <p>
              {profile.workerAccess !== 'read-write'
                ? 'Read-only'
                : props.readOnly
                  ? 'Read-only because this session uses Ask before any change.'
                  : 'Read-write · Review each file before applying changes.'}
            </p>
          )}
          {copy && !props.multiple && <p>Turn off Isolated copy to use the approved project folder.</p>}
          {entries.map(modelButton)}
        </>
      );
    if (provider !== WEBUI) return entries.map(modelButton);
    if (!props.multiple) return <p className="faint">Open WebUI models can only be workers, because the orchestrator has access to this PC. Choose one under Workers.</p>;
    return (
      <>
        <p className="faint">Runs on your server with no access to this PC. One at a time, for all sessions.</p>
        {webuiLoading && !catalog && (
          <p className="faint" role="status">
            Loading models from Open WebUI
          </p>
        )}
        {webuiError && (
          <p className="error-text" role="alert">
            {webuiError}
          </p>
        )}
        {entries.map(model => (
          <button type="button" key={model.id} className="model" role="checkbox" aria-checked={model.id === webuiModel} onClick={() => toggleWebui(model.id)}>
            {model.name}
          </button>
        ))}
      </>
    );
  };

  const none = field?.none ?? 'omp default';
  const firstIsolated = selected.find(choice => profiles.has(choice.model));
  const ompLabel = selected.length > 1 ? (firstIsolated ? `${groupName(firstIsolated.model)} + ${selected.length - 1}` : `${selected.length} models`) : inUse ? nameOf(inUse) : none;
  const ompTitle = selected.length > 1 ? selected.map(choice => nameOf(choice.model)).join(', ') : ompLabel;
  const plusWebui = webuiName && `+ ${webuiName}`;

  return (
    <>
      {field ? (
        <button type="button" className="picker-field" popoverTarget={id} style={{ anchorName: `--${id}` }} aria-label={`${label}: ${ompLabel}`} title={ompLabel}>
          <span className="ellipsis">{ompLabel}</span>
          <Icon name="chevron" />
        </button>
      ) : (
        <button type="button" className="picker" popoverTarget={id} style={{ anchorName: `--${id}` }} title={off ? `${label}: off` : `${label}: ${ompTitle}${plusWebui && ` ${plusWebui}`}`}>
          <span className="faint">{label}</span>
          <span className="picker-name">{off ? 'off' : ompLabel}</span>
          {showModels && selected.length === 1 && selected[0]!.thinking && <span className="faint">{selected[0]!.thinking}</span>}
          {!off && plusWebui && <span className="picker-name">{plusWebui}</span>}
          <Icon name="chevron" />
        </button>
      )}
      <div
        className="popover model-popover"
        id={id}
        ref={panel}
        popover="auto"
        style={{ positionAnchor: `--${id}` }}
        onKeyDown={onKeyDown}
        onToggle={event => {
          const opened = event.newState === 'open';
          setOpen(opened);
          if (!opened) return;
          setQuery('');
          setPicked(null);
          if (!showModels) {
            offBox.current!.focus();
            return;
          }
          search.current!.focus();
          // A list with an error is not kept, so opening again tries the provider again.
          if (modelsError) void loadModels(false);
          if (webuiError && !field) void loadWebui();
        }}
      >
        {props.multiple && (
          <button type="button" ref={offBox} className="model no-workers" role="checkbox" aria-checked={off} onClick={() => props.onOffChange(!off)}>
            No workers
          </button>
        )}
        {props.multiple && (!off || inherited) && (
          <div className="picker-limit">
            <WorkerLimit value={app.settings.maxWorkers} onChange={maxWorkers => void call('saveSettings', { ...app.settings, maxWorkers }, '')} />
            <p className="faint">For all sessions.</p>
          </div>
        )}
        {off && <p className="faint">The orchestrator does all the work itself. Clear “No workers” to enable workers.</p>}
        {props.multiple && props.running && !inherited && <p className="faint">Worker model changes take effect on the next turn.</p>}
        {props.multiple && props.manageIsolated && !inherited && app.isolatedProviders && (projectId || copy) && (
          <div className="picker-isolated">
            <button
              type="button"
              className="link"
              onClick={() => {
                panel.current?.hidePopover();
                props.manageIsolated?.();
              }}
            >
              Manage isolated providers
            </button>
            {copy ? (
              <p className="faint">{projectId ? 'Turn off Isolated copy to use isolated providers.' : 'Isolated providers require a new session with Isolated copy off.'}</p>
            ) : !profiles.size ? (
              <p className="faint">
                {app.isolatedProviders?.length
                  ? 'No isolated providers approved for this project. Edit Allowed project or add a provider.'
                  : 'Add a provider and choose this project to enable isolated workers.'}
              </p>
            ) : (
              <p className="faint">Choose a provider marked (isolated). No MCP access. You review each file change.</p>
            )}
          </div>
        )}
        {inherited && (
          <p className="faint">
            When enabled, workers use <strong>{ompLabel}</strong> with the orchestrator’s service, project, file permissions and MCP access. They return results to this orchestrator and cannot start
            other workers. Each task may cost extra.
          </p>
        )}
        {showModels && (
          <>
            <div className="row">
              <input
                ref={search}
                type="search"
                placeholder="Search models"
                aria-label={`Search ${label} models`}
                value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setPicked(null);
                }}
              />
              <button
                type="button"
                className="icon-button"
                onClick={() => {
                  void loadModels(true);
                  if (!field) void loadWebui();
                }}
                aria-label="Reload models"
                aria-busy={(!loaded && !modelsError) || (!field && webuiLoading)}
                title="Reload models"
              >
                <Icon name="refresh" />
              </button>
            </div>
            {!props.multiple && !field && chosen && props.value.model && chosen.thinking.length > 0 && (
              <div className="levels" role="group" aria-label="Thinking level">
                {['', ...chosen.thinking].map(level => (
                  <button type="button" key={level} aria-pressed={props.value.thinking === level} onClick={() => setThinking(chosen.id, level)}>
                    {level || 'auto'}
                  </button>
                ))}
              </div>
            )}
            {props.multiple && (selected.length > 0 || webuiModel) && (
              <>
                {selected.length > 1 && <p className="faint">The orchestrator picks one of these for each task.</p>}
                <ul className="chosen-models" aria-label="Chosen worker models">
                  {selected.map(({ model, thinking }) => (
                    <li key={model}>
                      <span className="ellipsis">{nameOf(model)}</span>
                      {!!byId(model)?.thinking.length && (
                        <select aria-label={`Thinking level for ${nameOf(model)}`} value={thinking} onChange={event => setThinking(model, event.target.value)}>
                          {['', ...byId(model)!.thinking].map(level => (
                            <option key={level} value={level}>
                              {level || 'auto'}
                            </option>
                          ))}
                        </select>
                      )}
                      <button type="button" className="icon-button" onClick={() => pick(model)} aria-label={`Remove ${nameOf(model)}`} title="Remove">
                        <Icon name="close" />
                      </button>
                    </li>
                  ))}
                  {webuiModel && (
                    <li>
                      <span className="ellipsis">{webuiName}</span>
                      <span className="faint">Open WebUI</span>
                      <button type="button" className="icon-button" onClick={() => toggleWebui(webuiModel)} aria-label={`Remove ${webuiName}`} title="Remove">
                        <Icon name="close" />
                      </button>
                    </li>
                  )}
                </ul>
              </>
            )}
            {allowDefault && !query && (
              <button type="button" className="model default-model" aria-pressed={!selected.length} onClick={() => pick('')}>
                {none} {!field && <span className="faint">from your omp settings</span>}
              </button>
            )}
            {modelsError && <p className="error-text">{modelsError}</p>}
            {!models && !modelsError && <p className="faint">Loading models from omp</p>}
            {models && query && groups.size === 0 && <p className="faint">No model matches “{query}”</p>}
            <div className="model-panes">
              <div ref={providerPane} className="model-list" role="group" aria-label="Providers">
                {[...groups].map(([provider, entries]) => (
                  <button type="button" key={provider} className="model provider" aria-pressed={shown === provider} onClick={() => setPicked(provider)}>
                    <span className="provider-dot" aria-hidden="true" />
                    <span className="ellipsis">{groupName(provider)}</span>
                    <span className="faint">{provider !== WEBUI || catalog ? entries.length : ''}</span>
                  </button>
                ))}
              </div>
              <div ref={modelPane} className="model-list" role="group" aria-label="Models">
                {shown !== null
                  ? paneOf(shown, groups.get(shown) ?? [])
                  : [...groups].map(([provider, entries]) => (
                      <section key={provider}>
                        <h4>{groupName(provider)}</h4>
                        {paneOf(provider, entries)}
                      </section>
                    ))}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
