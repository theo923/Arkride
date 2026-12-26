import { useMemo, useState } from 'react';
import type { AppSnapshot, ModelInfo, ModelChoice } from '../shared/types.ts';
import { MAX_WORKERS } from '../shared/limits.ts';
import { workerChoices } from '../shared/workerChoices.ts';
import { errorText, openSession, useStore } from './store.ts';
import { readMemory, saveMemory, withMemory } from './projectMemory.ts';
import { arenaRuns, parsePreset, rankModels, teamRun, type Arena, type Preset, type Role } from './teams.ts';
import { ArenaResults } from './TeamsArena.tsx';
import './teams.css';

interface Props {
  app: AppSnapshot;
  projectId: string;
  sessionId: string;
  close: () => void;
}
const presetsKey = 'agent-presets';
const role = ({ model = '', thinking = '' }: Partial<ModelChoice> = {}): Role => ({ model, thinking, instructions: '' });

function RoleEditor({ label, value, models, update, remove }: { label: string; value: Role; models: ModelInfo[]; update: (next: Role) => void; remove?: () => void }) {
  const entry = models.find(item => item.id === value.model);
  return (
    <div className="team-stack">
      <div className="team-row">
        <strong>{label}</strong>
        <select aria-label={`${label} model`} className="team-grow" value={value.model} onChange={e => update({ ...value, model: e.target.value, thinking: '' })}>
          <option value="">{remove ? 'Select model' : 'omp default'}</option>
          {value.model && !entry && <option value={value.model}>{value.model} (unavailable)</option>}
          {models.map(item => (
            <option key={item.id} value={item.id}>
              {item.id}
            </option>
          ))}
        </select>
        <select aria-label={`${label} thinking`} value={value.thinking} disabled={!entry?.thinking.length} onChange={e => update({ ...value, thinking: e.target.value })}>
          <option value="">Default thinking</option>
          {entry?.thinking.map(level => (
            <option key={level}>{level}</option>
          ))}
        </select>
        {remove && (
          <button onClick={remove} aria-label={`Remove ${label}`}>
            Remove
          </button>
        )}
      </div>
      <textarea
        rows={2}
        aria-label={`${label} instructions`}
        placeholder={`${label} instructions`}
        value={value.instructions}
        maxLength={4000}
        onChange={e => update({ ...value, instructions: e.target.value })}
      />
    </div>
  );
}

function ProjectTeams({ app, projectId, sessionId, close }: Props) {
  const catalog = useStore(s => s.models);
  const modelsError = useStore(s => s.modelsError);
  const quota = useStore(s => s.quota);
  const { defaults, disabledAccounts } = app.settings;
  const models = useMemo(() => {
    if (!catalog) return [];
    const available = new Set(
      workerChoices(
        catalog.map(m => ({ model: m.id, thinking: '' })),
        '',
        catalog,
        quota ?? undefined,
        disabledAccounts,
      ).map(m => m.model),
    );
    return catalog.filter(m => available.has(m.id));
  }, [catalog, quota, disabledAccounts]);
  const selected = app.sessions.find(item => item.id === sessionId && item.projectId === projectId);
  const [memory, setMemory] = useState(() => readMemory(projectId));
  const [presets, setPresets] = useState<Preset[]>(() => JSON.parse(localStorage.getItem(presetsKey) ?? '[]'));
  const fresh = (): Preset => ({ version: 1, name: '', planner: role(defaults.planner), workers: defaults.workersOff ? [] : defaults.workers.map(role) });
  const [team, setTeam] = useState(fresh);
  const [json, setJson] = useState('');
  const [sharing, setSharing] = useState(false);
  const [task, setTask] = useState('');
  const [opponent, setOpponent] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const arenaKey = `arena:${projectId}`;
  const [history, setHistory] = useState<Arena[]>(() => JSON.parse(localStorage.getItem(arenaKey) ?? '[]'));
  const [view, setView] = useState('');
  const current = history.find(arena => arena.id === view) ?? history[0];
  const ranked = useMemo(() => rankModels(models, task, history), [models, task, history]);
  const routed = ranked[0];
  const saved = presets.find(item => item.name === team.name.trim());
  function act(message: string, action: () => void) {
    setError('');
    setNotice('');
    try {
      action();
      setNotice(message);
    } catch (err) {
      setError(errorText(err));
    }
  }
  function storePresets(list: Preset[]) {
    localStorage.setItem(presetsKey, JSON.stringify(list));
    setPresets(list);
  }
  function saveArena(arena: Arena) {
    const list: Arena[] = JSON.parse(localStorage.getItem(arenaKey) ?? '[]');
    const index = list.findIndex(item => item.id === arena.id);
    if (index < 0) list.unshift(arena);
    else list[index] = arena;
    localStorage.setItem(arenaKey, JSON.stringify(list));
    setHistory(list);
    setView(arena.id);
  }
  const readyTeam = () => parsePreset(JSON.stringify(team));
  const launch = async (duel: boolean) => {
    setNotice('');
    setError('');
    setBusy(true);
    try {
      const prompt = withMemory(projectId, task.trim());
      if (!duel) {
        const { assignment, prompt: request } = teamRun(readyTeam(), prompt, models);
        const id = await window.arkride.call('missionStart', projectId, assignment, request);
        await openSession(id);
        close();
        return;
      }
      const runs = arenaRuns(team.planner.model, opponent, prompt, models);
      if (Math.random() < 0.5) runs.reverse();
      const arena: Arena = { id: '', title: task.trim().slice(0, 100), entries: [], revealed: false };
      for (const { assignment, prompt: request } of runs) {
        const id = await window.arkride.call('missionStart', projectId, assignment, request);
        arena.id ||= id;
        arena.entries.push({ id, model: assignment.planner.model, scores: [] });
        saveArena({ ...arena, entries: [...arena.entries] });
      }
      setNotice('Arena started. Review both answers below.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="teams-hub">
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="ok-text">
          {notice}
        </p>
      )}
      <section className="team-stack">
        <div className="team-row">
          <h3>Agent presets</h3>
          <select aria-label="Saved presets" value={saved?.name ?? ''} onChange={e => setTeam(presets.find(p => p.name === e.target.value) ?? fresh())}>
            <option value="">New preset</option>
            {presets.map(p => (
              <option key={p.name}>{p.name}</option>
            ))}
          </select>
          <input aria-label="Preset name" placeholder="Preset name" className="team-grow" value={team.name} maxLength={80} onChange={e => setTeam({ ...team, name: e.target.value })} />
          <button
            onClick={() =>
              act('Preset saved.', () => {
                const next = readyTeam();
                storePresets([next, ...presets.filter(p => p !== saved)]);
                setTeam(next);
              })
            }
          >
            {saved ? 'Update preset' : 'Save preset'}
          </button>
          {saved && <button onClick={() => act('Preset removed. Save to restore.', () => storePresets(presets.filter(p => p !== saved)))}>Delete preset</button>}
        </div>
        {modelsError && <p className="error-text">{modelsError}</p>}
        <RoleEditor label="Planner" value={team.planner} models={models} update={planner => setTeam({ ...team, planner })} />
        {team.workers.map((worker, index) => (
          <RoleEditor
            key={index}
            label={`Worker ${index + 1}`}
            value={worker}
            models={models}
            update={next => setTeam({ ...team, workers: team.workers.with(index, next) })}
            remove={() => setTeam({ ...team, workers: team.workers.toSpliced(index, 1) })}
          />
        ))}
        <div className="team-row">
          <button disabled={team.workers.length >= MAX_WORKERS} onClick={() => setTeam({ ...team, workers: [...team.workers, role()] })}>
            Add worker
          </button>
          <span className="faint">{team.workers.length ? 'Planner delegates as needed.' : 'Planner works alone.'}</span>
          <span className="spacer" />
          <button
            onClick={() =>
              act('Team JSON ready to copy.', () => {
                setJson(JSON.stringify(readyTeam(), null, 2));
                setSharing(true);
              })
            }
          >
            Export JSON
          </button>
          <button aria-expanded={sharing} onClick={() => setSharing(!sharing)}>
            {sharing ? 'Hide JSON' : 'Import JSON'}
          </button>
        </div>
        {sharing && (
          <>
            <textarea rows={5} aria-label="Team JSON" placeholder="Paste team JSON" value={json} onChange={e => setJson(e.target.value)} />
            <div className="team-row">
              <button
                onClick={() =>
                  act('Review the imported instructions before saving or starting.', () => {
                    const imported = parsePreset(json);
                    teamRun(imported, '', models);
                    setTeam(imported);
                  })
                }
              >
                Load for review
              </button>
              <span className="faint">Shares role instructions and models only. Remove secrets before sharing.</span>
            </div>
          </>
        )}
      </section>
      <section className="team-stack">
        <div className="team-row">
          <h3>Project memory</h3>
          <span className="faint">Saved notes and sources go to models in new sessions. Omit secrets.</span>
        </div>
        <textarea
          aria-label="Project memory"
          placeholder="Project conventions, decisions and constraints"
          rows={3}
          value={memory.notes}
          onChange={e => setMemory({ ...memory, notes: e.target.value })}
        />
        <div className="team-row">
          <input className="team-grow" aria-label="Source" placeholder="Source: document, path or session" value={memory.source} onChange={e => setMemory({ ...memory, source: e.target.value })} />
          {selected?.summary && (
            <button
              onClick={() =>
                setMemory({ notes: [memory.notes, selected.summary].filter(Boolean).join('\n'), source: [memory.source, `${selected.title} (${selected.id})`].filter(Boolean).join('; ') })
              }
            >
              Append session summary
            </button>
          )}
          <button
            onClick={() =>
              act(memory.notes.trim() ? 'Memory saved.' : 'Memory cleared.', () => {
                saveMemory(projectId, memory);
                setMemory(readMemory(projectId));
              })
            }
          >
            Save memory
          </button>
        </div>
      </section>
      <section className="team-stack">
        <h3>Run a task</h3>
        <textarea rows={3} aria-label="Team task" placeholder="Describe the task to route or compare" value={task} onChange={e => setTask(e.target.value)} />
        {routed && task.trim() && (
          <div className="team-row">
            <button
              onClick={() => setTeam({ ...team, planner: { ...team.planner, model: routed.model.id, thinking: routed.reasoning ? (routed.model.thinking.includes('high') ? 'high' : 'xhigh') : '' } })}
            >
              Use recommendation
            </button>
            <span className="team-grow">
              {routed.model.id} · {routed.reasoning ? 'deep reasoning' : 'general'} · {routed.price === undefined ? 'price unknown' : `$${routed.price.toFixed(2)}/M (4:1 mix)`} ·{' '}
              {routed.count ? `${routed.average!.toFixed(1)}/5 in ${routed.count} ratings` : 'not rated'}
            </span>
          </div>
        )}
        <div className="team-row">
          <button className="primary" disabled={busy || !task.trim() || !team.name.trim()} onClick={() => void launch(false)}>
            Start team
          </button>
          <span className="faint">Name the preset first. Isolated copy · always ask for approval.</span>
        </div>
        <div className="team-row">
          <h3>AI Arena</h3>
          <span>{team.planner.model || 'Choose a planner above'} vs.</span>
          <select className="team-grow" aria-label="Arena opponent" value={opponent} onChange={e => setOpponent(e.target.value)}>
            <option value="">Choose opponent</option>
            {ranked.map(({ model, average }) => (
              <option key={model.id} value={model.id} disabled={team.planner.model === model.id}>
                {model.id}
                {average ? ` · ${average.toFixed(1)}/5` : ''}
              </option>
            ))}
          </select>
          <button disabled={busy || !task.trim() || !team.planner.model || !opponent || opponent === team.planner.model} onClick={() => void launch(true)}>
            Start arena
          </button>
        </div>
        <p className="faint">Two isolated sessions, one prompt with saved memory. Default thinking, no worker or role instructions. Both runs can incur charges.</p>
      </section>
      {current && (
        <section className="team-stack">
          <div className="team-row">
            <h3>Compare results</h3>
            <select className="team-grow" aria-label="Arena history" value={current.id} onChange={e => setView(e.target.value)}>
              {history.map((arena, index) => (
                <option key={arena.id} value={arena.id}>
                  #{history.length - index} · {arena.title}
                </option>
              ))}
            </select>
          </div>
          <ArenaResults key={current.id} arena={current} sessions={app.sessions} busy={busy} close={close} save={next => act('', () => saveArena(next))} />
        </section>
      )}
    </div>
  );
}

export function TeamsHub(props: Props) {
  return props.projectId ? <ProjectTeams key={props.projectId} {...props} /> : <p>Choose a project to configure its team.</p>;
}
