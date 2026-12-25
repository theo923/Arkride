import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { ADVISOR_TOOLS, type AdvisorEntry, type AdvisorFile, type AdvisorScope, type ModelInfo } from '../shared/types.ts';
import { modelOf } from './advisorModel.ts';
import { Frame } from './CommandDialogs.tsx';
import { askDialog } from './dialogQueue.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { errorText, loadModels, useStore } from './store.ts';

const TABS: [AdvisorScope, string][] = [
  ['project', 'This project'],
  ['user', 'All projects'],
];
/** Granted, these can change files or run commands. */
const RISKY = ['bash', 'edit', 'write', 'eval', 'ast_edit', 'debug', 'task', 'lsp', 'github', 'gitlab', 'rewind', 'manage_skill', 'learn'];

interface Draft {
  instructions: string;
  /** `key` tells the rows apart while editing; it is not saved. */
  advisors: (AdvisorEntry & { key: number })[];
}

let keys = 0;

const draftOf = (file: AdvisorFile): Draft => ({ instructions: file.instructions, advisors: file.advisors.map(entry => ({ ...entry, key: ++keys })) });
const saved = (draft: Draft) => ({ instructions: draft.instructions, advisors: draft.advisors.map(({ key, ...entry }) => entry) });
const isChanged = (file: AdvisorFile, draft: Draft) => JSON.stringify(saved(draft)) !== JSON.stringify({ instructions: file.instructions, advisors: file.advisors });

const newAdvisor = (): AdvisorEntry & { key: number } => ({
  key: ++keys,
  name: '',
  enabled: true,
  model: '',
  tools: null,
  reviewMode: 'turn',
  reviewInterval: 1,
  syncBacklog: '',
  scope: 'all',
  includeReasoning: true,
  maxNotesPerUpdate: null,
  instructions: '',
});

interface AdvisorFormProps {
  entry: AdvisorEntry;
  models: ModelInfo[];
  onChange: (change: Partial<AdvisorEntry>) => void;
  onRemove: () => void;
}

function AdvisorForm({ entry, models, onChange, onRemove }: AdvisorFormProps) {
  const { model, id, level } = modelOf(entry.model, models);
  const levels = model ? model.thinking : [];
  const tools = [...new Set([...ADVISOR_TOOLS, ...(entry.tools ?? [])])];
  return (
    <article aria-label={entry.name || 'New advisor'}>
      <div className="row">
        <input type="text" aria-label="Advisor name" placeholder="Name" value={entry.name} onChange={event => onChange({ name: event.target.value })} />
        <label className="check">
          <input type="checkbox" role="switch" checked={entry.enabled} onChange={event => onChange({ enabled: event.target.checked })} />
          On
        </label>
        <button type="button" onClick={onRemove}>
          Remove
        </button>
      </div>
      <div className="advisor-pair">
        <div className="model-field">
          Model
          <ModelPicker
            label="Advisor model"
            value={{ model: entry.model ? id : '', thinking: '' }}
            onChange={choice => onChange({ model: choice.model })}
            allowDefault
            field={{ models, none: "omp's advisor model" }}
          />
        </div>
        <label>
          Thinking level
          <select value={level} disabled={!levels.length && !level} onChange={event => onChange({ model: event.target.value ? `${id}:${event.target.value}` : id })}>
            <option value="">Default</option>
            {[...new Set([...levels, ...(levels.length ? ['auto'] : []), ...(level ? [level] : [])])].map(option => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label>
          Review
          <select value={entry.reviewMode} onChange={event => onChange({ reviewMode: event.target.value as AdvisorEntry['reviewMode'] })}>
            <option value="turn">Every turn</option>
            <option value="agent-end">When a run ends</option>
          </select>
        </label>
        <label>
          Every Nth time
          <input type="number" min={1} value={entry.reviewInterval} onChange={event => onChange({ reviewInterval: event.target.valueAsNumber || 1 })} />
        </label>
      </div>
      <label>
        Instructions
        <textarea rows={3} value={entry.instructions} onChange={event => onChange({ instructions: event.target.value })} />
      </label>
      <details>
        <summary>More</summary>
        <div>
          <fieldset>
            <legend>Tools</legend>
            <label className="check">
              <input type="checkbox" checked={entry.tools === null} onChange={event => onChange({ tools: event.target.checked ? null : ['read', 'grep', 'glob'] })} />
              omp's default
            </label>
            {entry.tools && (
              <>
                <div className="tools">
                  {tools.map(tool => (
                    <label key={tool} className="check" title={RISKY.includes(tool) ? 'Can change files or run commands' : undefined}>
                      <input
                        type="checkbox"
                        checked={entry.tools!.includes(tool)}
                        onChange={event => onChange({ tools: event.target.checked ? [...entry.tools!, tool] : entry.tools!.filter(other => other !== tool) })}
                      />
                      {tool}
                      {RISKY.includes(tool) && <span className="warn-text"> ⚠</span>}
                    </label>
                  ))}
                </div>
                <p className="warn-text">⚠ can change files or run commands</p>
              </>
            )}
          </fieldset>
          <div className="advisor-pair">
            <label>
              Wait for review
              <select value={entry.syncBacklog} onChange={event => onChange({ syncBacklog: event.target.value as AdvisorEntry['syncBacklog'] })}>
                <option value="">omp's setting</option>
                <option value="off">Never</option>
                <option value="1">When 1 behind</option>
                <option value="3">When 3 behind</option>
                <option value="5">When 5 behind</option>
                <option value="strict">Until every review is done</option>
              </select>
            </label>
            <label>
              Sessions
              <select value={entry.scope} onChange={event => onChange({ scope: event.target.value as AdvisorEntry['scope'] })}>
                <option value="all">All</option>
                <option value="main">Main only</option>
                <option value="subagent">Subagents only</option>
              </select>
            </label>
            <label>
              Most notes per review (1–32)
              <input
                type="number"
                min={1}
                max={32}
                placeholder="Inherit"
                value={entry.maxNotesPerUpdate ?? ''}
                onChange={event => onChange({ maxNotesPerUpdate: event.target.value ? event.target.valueAsNumber : null })}
              />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={entry.includeReasoning} onChange={event => onChange({ includeReasoning: event.target.checked })} />
            Include the agent's reasoning
          </label>
        </div>
      </details>
    </article>
  );
}

export function AdvisorDialog() {
  const projectId = useStore(state => state.projectId)!;
  const session = useStore(state => state.app!.sessions.find(entry => entry.id === state.sessionId));
  const models = useStore(state => state.models);
  const dialog = useRef<HTMLDialogElement>(null);
  const [files, setFiles] = useState<Record<AdvisorScope, AdvisorFile> | null>(null);
  const [drafts, setDrafts] = useState<Record<AdvisorScope, Draft> | null>(null);
  const [tab, setTab] = useState<AdvisorScope>('project');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const changed = files && drafts ? TABS.map(([scope]) => scope).filter(scope => isChanged(files[scope], drafts[scope])) : [];

  useEffect(() => {
    if (!models) void loadModels(false);
    window.arkride.call('advisorRead', projectId).then(
      found => {
        setFiles(found);
        setDrafts({ project: draftOf(found.project), user: draftOf(found.user) });
      },
      error => setProblem(errorText(error)),
    );
  }, []);

  /** Says no while it asks about unsaved changes, and closes on the answer. */
  const mayClose = () => {
    if (busy.current) return false;
    if (!changed.length) return true;
    void askDialog({ message: 'Discard the changes to the advisors?', buttons: ['Cancel', 'Discard'], primary: 1 }).then(choice => {
      if (choice === 1) dialog.current?.close();
    });
    return false;
  };
  const save = async () => {
    if (busy.current || !files || !drafts || !changed.length) return;
    busy.current = true;
    setSaving(true);
    setProblem('');
    try {
      for (const scope of changed) {
        const file = await window.arkride.call('advisorSave', projectId, { scope, ...saved(drafts[scope]) });
        // Kept at once: a later tab's rejection must not save this one again.
        setFiles(current => ({ ...current!, [scope]: file }));
        setDrafts(current => ({ ...current!, [scope]: draftOf(file) }));
      }
      dialog.current?.close();
    } catch (error) {
      setProblem(errorText(error));
      setSaving(false);
      busy.current = false;
    }
  };
  const toggle = async (on: boolean) => {
    setProblem('');
    try {
      await window.arkride.call('setAdvisor', session!.id, on);
    } catch (error) {
      setProblem(errorText(error));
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

  const file = files?.[tab];
  const draft = drafts?.[tab];
  const update = (next: Draft) => setDrafts(current => ({ ...current!, [tab]: next }));
  return (
    <Frame
      dialog={dialog}
      title="Advisor"
      className="advisor"
      mayClose={mayClose}
      onSubmit={() => void save()}
      header={
        <div className="settings-tabs" role="tablist" aria-label="Advisor files" onKeyDown={onTabKey}>
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      }
      footer={
        <>
          {problem && (
            <p className="error-text" role="alert">
              {problem}
            </p>
          )}
          <button type="button" disabled={saving} onClick={() => mayClose() && dialog.current!.close()}>
            Cancel
          </button>
          <button className="primary" disabled={saving || !changed.length}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="settings-panel" role="tabpanel">
        <p className="faint">An advisor is a second model that reviews the agent's work and sends it notes; it uses extra tokens.</p>
        {session ? (
          <label className="check">
            <input type="checkbox" role="switch" checked={!!session.advisor} onChange={event => void toggle(event.target.checked)} />
            Advisor on in this session
          </label>
        ) : (
          <p className="faint">It can be turned on in a session.</p>
        )}
        {file && draft ? (
          <>
            <p className="faint">
              {file.path}
              {file.exists ? '' : ' (not created yet)'}
            </p>
            {file.problems.map(text => (
              <p key={text} className={file.readable ? 'warn-text' : 'error-text'}>
                {text}
              </p>
            ))}
            {file.readable && (
              <>
                <label>
                  Shared instructions
                  <textarea rows={3} value={draft.instructions} onChange={event => update({ ...draft, instructions: event.target.value })} />
                </label>
                {draft.advisors.map(entry => (
                  <AdvisorForm
                    key={entry.key}
                    entry={entry}
                    models={models ?? []}
                    onChange={change => update({ ...draft, advisors: draft.advisors.map(other => (other === entry ? { ...entry, ...change } : other)) })}
                    onRemove={() => update({ ...draft, advisors: draft.advisors.filter(other => other !== entry) })}
                  />
                ))}
                <button type="button" onClick={() => update({ ...draft, advisors: [...draft.advisors, newAdvisor()] })}>
                  Add advisor
                </button>
              </>
            )}
          </>
        ) : (
          !problem && <p className="faint">Loading</p>
        )}
      </div>
    </Frame>
  );
}
