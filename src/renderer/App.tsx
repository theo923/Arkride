import { type CSSProperties, memo, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import logo from '../../build/icon.png?inline';
import { ISOLATED_PROVIDER, hasIsolated } from '../shared/isolated.ts';
import type {
  AgentMeta,
  AgentSnapshot,
  Approval,
  Assignment,
  CommandInfo,
  ImageAttachment,
  ProgressReport,
  Project,
  QuotaAccount,
  QuotaWindow,
  SessionInfo,
  SessionSnapshot,
} from '../shared/types.ts';
import { STALE_MS, workerChoices } from '../shared/workerChoices.ts';
import { identityText, planName, PROVIDERS } from './accounts.ts';
import { Composer } from './controls.tsx';
import { SessionModels } from './SessionRouting.tsx';
import { applyModelSettings } from './sessionPicker.ts';
import { finalizable, mergedSessions, sidebarActivity, sidebarSessions } from './sessionOrder.ts';
import { PeerSidebar } from './PeerSidebar.tsx';
import { SidebarResizer } from './SidebarResizer.tsx';
import { Icon, StatusGlyph } from './Icon.tsx';
import { Markdown } from './Markdown.tsx';
import { Menu } from './Menu.tsx';
import { Missions } from './Missions.tsx';
import { AdvisorDialog } from './AdvisorDialog.tsx';
import { askDialog } from './dialogQueue.ts';
import { Frame, HotkeysDialog, ResumeDialog } from './CommandDialogs.tsx';
import { WorkspaceReviewDialog } from './WorkspaceReview.tsx';
import { OpenCount, OpenItems, useWorkReview } from './OpenItems.tsx';
import { Request } from './Requests.tsx';
import { Settings } from './Settings.tsx';
import { Onboarding } from './Onboarding.tsx';
import { MAC, WEB } from './platform.ts';
import { NasPicker } from './NasPicker.tsx';
import {
  call,
  commandProblem,
  dotStatus,
  NARROW,
  forgetWorker,
  formatCost,
  formatDuration,
  formatTokens,
  isActive,
  pinKey,
  type Layout,
  removeSession,
  sendMessage,
  loadCommands,
  loadModels,
  notify,
  openProject,
  errorText,
  openSession,
  openShortcut,
  parentOf,
  set,
  shortModel,
  shownWorkers,
  showWorker,
  tileWorkers,
  togglePin,
  addProject,
  collapseProjects,
  toggleFold,
  toggleSidebar,
  STATUS_LABEL,
  useNow,
  useStore,
  workerCommands,
  workerTree,
} from './store.ts';
import { workerName, workerPath } from './workerName.ts';
import { Transcript, WorkerChip, useKeptTop } from './Transcript.tsx';

function AddProject({ sidebar, onLeave }: { sidebar?: boolean; onLeave?: () => void }) {
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <button
        className={sidebar ? 'icon-button' : 'primary'}
        aria-label={sidebar ? 'Add project' : undefined}
        title={sidebar ? 'Add project' : undefined}
        onClick={() => {
          if (WEB) setChoosing(true);
          else
            void addProject().then(id => {
              if (id) onLeave?.();
            });
        }}
      >
        {sidebar ? <Icon name="plus" /> : 'Choose a folder'}
      </button>
      {choosing && createPortal(<NasPicker close={() => setChoosing(false)} opened={onLeave} />, document.body)}
    </>
  );
}

function RemoveSessionDialog() {
  const entry = useStore(state => state.removeConfirmation);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!entry) return;
    dialog.current?.showModal();
    // Not the header's close button, which comes first.
    cancel.current?.focus();
  }, [entry]);

  if (!entry) return null;
  const close = () => set({ removeConfirmation: null });
  const remove = () => {
    close();
    void call('removeSession', entry.id);
  };

  return createPortal(
    <dialog ref={dialog} className="app-dialog" aria-labelledby="remove-session-title" aria-describedby="remove-session-description" onClose={close}>
      <header>
        <span id="remove-session-title">Arkride</span>
        <button className="icon-button" type="button" aria-label="Cancel" onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </header>
      <p id="remove-session-description">Remove this session and its isolated copy? Changes you have not finalized are lost.</p>
      <footer>
        <button ref={cancel} type="button" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button className="primary" type="button" onClick={remove}>
          Remove session
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}

function watchNarrow(listener: () => void) {
  NARROW.addEventListener('change', listener);
  return () => NARROW.removeEventListener('change', listener);
}

const NO_COMMANDS: CommandInfo[] = [];

/** The current project's commands; none until omp has listed them. */
function useCommands() {
  const commands = useStore(state => state.commands[state.projectId ?? '']) ?? NO_COMMANDS;
  const approved = useStore(state => state.app!.isolatedProviders?.some(profile => profile.projectId === state.projectId));
  return approved ? commands : commands.filter(command => command.name !== 'isolated');
}

/** Removal stops the worker and the ones it started, so ask while any of them works. */
async function removeWorker(session: SessionSnapshot, id: string) {
  const busy = shownWorkers(session).some(({ meta }) => (meta.id === id || meta.id.startsWith(`${id}.`)) && isActive(meta.status));
  if (busy && (await askDialog({ message: `${workerPath(id)} is still working. Stop it and remove it?`, buttons: ['Cancel', 'Remove worker'], primary: 1 })) !== 1) return;
  void call('removeWorker', session.id, id).then(() => forgetWorker(session.id, id));
}

function RemoveWorker({ session, id, quiet }: { session: SessionSnapshot; id: string; quiet?: boolean }) {
  return (
    <button className={quiet ? 'icon-button quiet' : 'icon-button'} aria-label={`Remove ${workerPath(id)}`} title="Remove this worker from the session" onClick={() => void removeWorker(session, id)}>
      <Icon name="close" />
    </button>
  );
}

const clockTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** As omp writes the time to a reset: `46m`, `1h 15m`, `2d 4h`. */
function formatUntil(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const [big, unit, small, smallUnit] = minutes < 1440 ? [Math.floor(minutes / 60), 'h', minutes % 60, 'm'] : [Math.floor(minutes / 1440), 'd', Math.floor(minutes / 60) % 24, 'h'];
  return small ? `${big}${unit} ${small}${smallUnit}` : `${big}${unit}`;
}

function QuotaCell({ name, window: { label, left, resetsAt }, now }: { name: string; window: QuotaWindow; now: number }) {
  // Rounded down, but a little left never reads as none. The addend undoes float error: 0.29 * 100 is 28.999….
  const percent = Math.floor(left * 100 + 1e-9);
  const shown = percent < 1 && left > 0 ? '<1%' : `${Math.max(0, percent)}%`;
  const reset = resetsAt === undefined ? '' : ` Resets ${new Date(resetsAt).toLocaleString()}`;
  return (
    <div className="quota-cell" data-low={left <= 0.1 ? 'bad' : left <= 0.35 ? 'warn' : undefined} title={`${name}, ${label}: ${shown} left.${reset}`}>
      <div className="quota-figures">
        <span className="ellipsis">{label}</span>
        <strong>{shown}</strong>
        <span className="quota-reset">{resetsAt === undefined ? '' : resetsAt > now ? formatUntil(resetsAt - now) : 'resetting'}</span>
      </div>
      <div className="quota-bar" role="meter" aria-label={`${name} ${label} quota left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, percent)} aria-valuetext={`${shown} left`}>
        <span style={{ width: `${left * 100}%` }} />
      </div>
    </div>
  );
}

function QuotaGroup({ account, current, asOf, error, now }: { account: QuotaAccount; current: boolean; asOf: boolean; error?: string; now: number }) {
  const { provider, plan, email, identity, windows, fetchedAt } = account;
  const name = PROVIDERS[provider] ?? provider;
  const readable = planName(plan);
  const full = identity ? identityText(identity) : email;
  const off = useStore(state => {
    const routing = state.app!.sessions.find(entry => entry.id === state.sessionId)?.routing;
    return !!account.key && !!(routing ?? state.app!.settings).disabledAccounts?.[provider]?.includes(account.key);
  });
  return (
    <section data-current={current}>
      <h4>
        <span className="ellipsis" title={full}>
          {name}
          {readable && <span className="quota-plan">{readable}</span>}
          {off && (
            <span className="quota-plan" title="Turned off for the selected session or new session defaults">
              Off
            </span>
          )}
        </span>
        {asOf && (
          <span className="quota-note" title={error}>
            as of {clockTime(fetchedAt)}
          </span>
        )}
      </h4>
      {windows.length ? (
        <div className="quota-windows">
          {windows.map(window => (
            <QuotaCell key={window.id} name={readable ? `${name} ${readable}` : name} window={window} now={now} />
          ))}
        </div>
      ) : (
        <div className="quota-note" title={error}>
          Quota unavailable
        </div>
      )}
    </section>
  );
}

function QuotaPanel() {
  const quota = useStore(state => state.quota);
  const model = useStore(state => state.session?.agents[0]?.meta.model || state.app!.settings.defaults.planner.model);
  const now = useNow(!!quota?.accounts.length, 30_000);
  if (!quota) return null;
  const { accounts, error } = quota;
  if (!accounts.length)
    return error ? (
      <p className="quota faint" title={error}>
        Quota unavailable
      </p>
    ) : null;
  const current = model.slice(0, Math.max(0, model.indexOf('/')));
  const stale = (account: QuotaAccount) => !!error || now - account.fetchedAt > STALE_MS;
  // One note at the top when every figure is old, with the oldest time. An account without windows has none.
  const reported = accounts.filter(account => account.windows.length);
  const allStale = reported.length > 0 && reported.every(stale);
  return (
    <div className="quota" aria-label="Provider quota left" role="group">
      {allStale && (
        <div className="quota-note quota-asof" title={error}>
          as of {clockTime(Math.min(...reported.map(account => account.fetchedAt)))}
        </div>
      )}
      {accounts
        .toSorted((a, b) => Number(b.provider === current) - Number(a.provider === current))
        .map(account => (
          <QuotaGroup key={account.id} account={account} current={account.provider === current} asOf={!allStale && account.windows.length > 0 && stale(account)} error={error} now={now} />
        ))}
    </div>
  );
}

/** Shown only while a newer build waits; applying it restarts Arkride. */
function UpdateButton() {
  const update = useStore(state => state.update);
  const [applying, setApplying] = useState(false);
  if (!update?.available) return null;
  const apply = async () => {
    if (update.busy) {
      const choice = await askDialog({ message: 'Work is still running.', detail: 'Updating stops it and drops queued messages; history is kept.', buttons: ['Cancel', 'Update'], primary: 1 });
      if (choice !== 1) return;
    }
    setApplying(true);
    // `call` shows the error; on success the app restarts, or on macOS quits with the new disk image open.
    call('applyUpdate').catch(() => setApplying(false));
  };
  return (
    <button
      className="primary update"
      title={update.needsRebuild ? 'The code changed since this build' : update.builtAt === undefined ? undefined : `New build from ${new Date(update.builtAt).toLocaleString()}`}
      disabled={applying}
      onClick={() => void apply()}
    >
      {update.needsRebuild ? (applying ? 'Rebuilding…' : 'Rebuild & restart') : applying ? 'Updating…' : MAC && update.mode === 'installed' ? 'Quit and open update' : 'Update Arkride'}
    </button>
  );
}

/** Opens the review that finalizes an isolated copy: beside its session in the list, and at the head of its orchestrator. */
function FinalizeButton({ info, onClick }: { info: SessionInfo; onClick(): void }) {
  /** The merge session that will finalize this one. */
  const mergedBy = useStore(state => state.app!.sessions.find(entry => entry.hasCopy && entry.mergeSources?.includes(info.id)));
  const label = info.finalizing
    ? 'Finalizing changes…'
    : info.running
      ? 'Finalize changes (wait until the session stops working)'
      : mergedBy
        ? `Being merged by “${mergedBy.title || 'New session'}”. Finalize or remove that session first.`
        : info.hasChanges
          ? 'Finalize changes'
          : 'Finalize changes (none yet)';
  return (
    <button
      className="icon-button finalize"
      data-changes={info.hasChanges}
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      aria-busy={info.finalizing || info.running}
      disabled={info.finalizing || info.running || !!mergedBy}
      onClick={onClick}
    >
      <Icon name="merge" />
    </button>
  );
}

/** What the finalize-all dialog was opened with: only these sessions are sent, whatever changes meanwhile. */
interface FinalizeOffer {
  ids: string[];
  titles: string[];
  working: number;
}

/** Finalizes every isolated session of a project that is not working, in one go. */
function FinalizeAll({ project }: { project: Project }) {
  const sessions = useStore(state => state.app!.sessions);
  const running = useStore(state => state.app!.finalizingProjects.includes(project.id));
  const [offer, setOffer] = useState<FinalizeOffer>();
  const { changed, working, ready, merging } = finalizable(sessions, project.id);
  if (!changed.length && !running && !offer) return null;
  const why = merging ? 'a merge session has them; finalize or remove it first' : working ? 'every session with changes is working' : 'already being finalized';
  const label = running ? 'Finalizing changes…' : ready.length ? `Finalize all changes (${ready.length} ${ready.length === 1 ? 'session' : 'sessions'})` : `Finalize all changes (${why})`;
  const open = () =>
    setOffer({
      ids: ready.map(entry => entry.id),
      titles: ready.map(entry => {
        // What such a run left behind may be half done.
        const ended = entry.status === 'failed' ? ' (stopped with an error)' : entry.status === 'aborted' ? ' (stopped)' : '';
        return `${entry.title || 'New session'}${ended}`;
      }),
      working,
    });
  return (
    <>
      <button className="icon-button finalize" title={label} aria-label={label} aria-haspopup="dialog" aria-busy={running} disabled={running || !ready.length} onClick={open}>
        <Icon name="merge" />
        {!running && ready.length > 0 && (
          <span className="finalize-count" aria-hidden="true">
            {ready.length}
          </span>
        )}
      </button>
      {offer && createPortal(<FinalizeAllDialog project={project} offer={offer} onClose={() => setOffer(undefined)} />, document.body)}
    </>
  );
}

const FINALIZE_WAYS = [
  { way: 'turns', name: 'One by one', hint: 'Git merges them, oldest first. A session’s own agent steps in only when there is a conflict.' },
  {
    way: 'orchestrator',
    name: 'With an orchestrator',
    hint: 'A new session reads all the changes, combines them, checks the result, then finalizes. Sessions with no changes are left out.',
  },
] as const;

function FinalizeAllDialog({ project, offer: { ids, titles, working }, onClose }: { project: Project; offer: FinalizeOffer; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [way, setWay] = useState<(typeof FINALIZE_WAYS)[number]['way']>('turns');
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState('');
  const { mergeModel, defaults } = useStore(state => state.app!.settings);
  const { model, thinking } = mergeModel?.model ? mergeModel : defaults.planner;
  const modelName = useStore(state => state.models?.find(entry => entry.id === model)?.name) ?? (model || 'omp’s default model');
  const finalize = (reviewed: string[]) => {
    if (starting) return;
    if (way === 'turns') {
      dialog.current!.close();
      void call('projectFinalize', project.id, ids, reviewed).then(({ finalized, failed }) => {
        if (failed.length) set({ error: `Not finalized: ${failed.map(({ title, reason }) => `${title || 'New session'} (${reason})`).join('; ')}` });
        notify(`Finalized ${finalized} ${finalized === 1 ? 'session' : 'sessions'}`);
      });
      return;
    }
    setStarting(true);
    setFailure('');
    window.arkride.call('mergeSession', project.id, ids, reviewed).then(
      id => {
        dialog.current?.close();
        void openSession(id);
      },
      (reason: unknown) => {
        setStarting(false);
        setFailure(errorText(reason));
      },
    );
  };
  const action = way === 'turns' ? 'Finalize' : 'Start merging';
  const { submit, confirmation, label } = useWorkReview(ids, () => dialog.current?.close(), finalize, action, starting);
  return (
    <Frame
      dialog={dialog}
      title="Finalize all changes"
      className="finalize-dialog"
      mayClose={() => !starting}
      onSubmit={submit}
      onClose={onClose}
      header={<span className="faint">{project.name}</span>}
      footer={
        <>
          {failure && (
            <span className="error-text" role="alert">
              {failure}
            </span>
          )}
          <button type="button" disabled={starting} onClick={() => dialog.current!.close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={starting}>
            {starting ? 'Starting…' : label}
          </button>
        </>
      }
    >
      {confirmation}
      <ul className="finalize-list" aria-label="Sessions to finalize">
        {titles.map((title, index) => (
          <li key={ids[index]}>{title}</li>
        ))}
      </ul>
      {working > 0 && (
        <p className="faint">
          {working} working {working === 1 ? 'session is' : 'sessions are'} skipped.
        </p>
      )}
      <fieldset className="finalize-ways" aria-label="How to finalize them" disabled={starting}>
        {FINALIZE_WAYS.map(entry => {
          const short = entry.way === 'orchestrator' && ids.length < 2;
          return (
            <label key={entry.way}>
              <input type="radio" name="way" checked={way === entry.way} disabled={short} onChange={() => setWay(entry.way)} />
              <span>
                <strong>{entry.name}</strong>
                <span className="faint">
                  {entry.hint}
                  {short && ' Needs at least 2 sessions.'}
                </span>
                {entry.way === 'orchestrator' && (
                  <span className="faint">
                    Model: <strong>{modelName}</strong>
                    {thinking && ` · ${thinking} thinking`}. Change it in Settings.
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="faint">Isolated copies that were merged are deleted, including files git ignores.</p>
    </Frame>
  );
}

/** `onLeave` runs when a choice shows something beside the sidebar. */
function Sidebar({ onLeave }: { onLeave?: () => void }) {
  const app = useStore(state => state.app)!;
  const projectId = useStore(state => state.projectId);
  const sessionId = useStore(state => state.sessionId);
  const session = useStore(state => state.session);
  const workerId = useStore(state => state.workerId);
  const unread = useStore(state => state.unread);
  const folded = useStore(state => state.folded);
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => JSON.parse(localStorage.getItem('pinnedSessions') ?? '[]'));
  const scroll = useRef<HTMLDivElement>(null);
  const { byProject, roots, children, greyed } = sidebarSessions(app.sessions);
  const activity = sidebarActivity(app.sessions, unread, pinnedIds);
  const merged = mergedSessions(app.sessions);

  const choose = (id: string) => {
    openProject(id);
    onLeave?.();
  };
  const finalizeSession = (id: string) => {
    void openSession(id);
    // After it, as opening another session closes a review.
    set({ dialog: 'review' });
    onLeave?.();
  };
  const leaveProject = (id: string) => {
    if (projectId === id) set({ projectId: null, sessionId: null, session: null });
  };
  const archiveProject = async (project: Project) => {
    const working = app.sessions.some(entry => entry.projectId === project.id && (isActive(entry.status) || entry.needsInput));
    if (working) {
      const choice = await askDialog({ message: `Archive ${project.name}?`, detail: 'Its sessions that are still working will be stopped.', buttons: ['Cancel', 'Archive'], primary: 1 });
      if (choice !== 1) return;
    }
    void call('archiveProject', project.id).then(() => notify(`Archived ${project.name}. Add its folder again to restore it.`));
    leaveProject(project.id);
  };
  /** An isolated copy with nothing to finalize has the branch for its mark. */
  const isolated = (entry: SessionInfo) => entry.isolated && !entry.hasChanges;
  /** A done session in an isolated copy: the green branch stands for both, in place of the tick. */
  const doneCopy = (entry: SessionInfo) => isolated(entry) && !entry.needsInput && !unread.includes(entry.id) && (entry.status === 'completed' || (entry.status === 'idle' && merged.has(entry.id)));
  const branchMark = (label: string, done?: boolean) => (
    <span className="isolated-mark" data-done={done} role="img" aria-label={label} title={label}>
      <Icon name="branch" />
    </span>
  );
  /** A session's mark in the list: unread unless something about it matters more. */
  const mark = (entry: SessionInfo) => {
    if (doneCopy(entry)) return branchMark(`${merged.get(entry.id) ?? STATUS_LABEL[entry.status]}. Works in an isolated copy`, true);
    return unread.includes(entry.id) && !entry.needsInput && entry.status !== 'failed' ? (
      <span className="status unread-dot" role="img" aria-label="Unread" title="Unread" />
    ) : (
      <SessionGlyph entry={entry} merged={merged.get(entry.id)} />
    );
  };
  const sessionPin = ({ id, title }: SessionInfo) => {
    const pinned = pinnedIds.includes(id);
    const label = pinned ? 'Unpin session' : 'Pin session';
    return (
      <button
        className={pinned ? 'icon-button pin' : 'icon-button pin quiet'}
        title={label}
        aria-label={`${label}: ${title || 'New session'}`}
        aria-pressed={pinned}
        onClick={() => {
          const next = pinned ? pinnedIds.filter(value => value !== id) : [id, ...pinnedIds];
          localStorage.setItem('pinnedSessions', JSON.stringify(next));
          setPinnedIds(next);
        }}
      >
        <Icon name="pin" />
      </button>
    );
  };
  const activitySection = (label: string, entries: SessionInfo[]) => {
    if (!entries.length) return null;
    return (
      <section className="activity" aria-label={label}>
        <h2>{label}</h2>
        {entries.map(entry => {
          const project = app.projects.find(project => project.id === entry.projectId)!.name;
          const title = entry.title || 'New session';
          return (
            <div key={entry.id} className="session-row" data-selected={entry.id === sessionId}>
              <button
                title={`${title} — ${project}`}
                aria-current={entry.id === sessionId}
                onClick={() => {
                  openShortcut(entry);
                  onLeave?.();
                }}
              >
                {mark(entry)}
                <span className="ellipsis">{title}</span>
                <small className="ellipsis">{project}</small>
              </button>
              {sessionPin(entry)}
            </div>
          );
        })}
      </section>
    );
  };
  /** What a folded project or group must not hide. */
  const callingOf = (entries: SessionInfo[]) => entries.find(entry => entry.needsInput) ?? entries.find(entry => isActive(entry.status)) ?? entries.find(entry => unread.includes(entry.id));
  const grouped = (id: string): SessionInfo[] => (children.get(id) ?? []).flatMap(entry => [entry, ...grouped(entry.id)]);
  /** A session, with those it merges or merged grouped under it. */
  const sessionItem = (entry: SessionInfo) => {
    const group = children.get(entry.id);
    const expanded = !folded.includes(entry.id);
    const hidden = group && !expanded ? grouped(entry.id) : [];
    const calling = hidden.length ? callingOf(hidden) : undefined;
    return (
      <div key={entry.id}>
        <div className="session-row" data-selected={entry.id === sessionId} data-greyed={greyed.has(entry.id)} data-group={!!group}>
          <button
            onClick={() => {
              // A click on the group already open folds or expands it; on another it opens expanded.
              if (group && (entry.id === sessionId || !expanded)) toggleFold(entry.id);
              if (entry.id === sessionId) return;
              void openSession(entry.id);
              onLeave?.();
            }}
            aria-current={entry.id === sessionId}
          >
            {mark(entry)}
            <span className="ellipsis">{entry.title || 'New session'}</span>
            <OpenCount count={hidden.reduce((count, child) => count + (child.openItems?.length ?? 0), entry.openItems?.length ?? 0)} />
            {isolated(entry) && !doneCopy(entry) && branchMark('Works in an isolated copy')}
          </button>
          {/* Laid over the status mark, and shown in its place on hover. */}
          {group && (
            <button
              className="icon-button group-fold"
              title={expanded ? 'Fold merged sessions' : 'Expand merged sessions'}
              aria-label={`Sessions merged by ${entry.title || 'New session'}`}
              aria-expanded={expanded}
              onClick={() => toggleFold(entry.id)}
            >
              <Icon name="chevron" />
            </button>
          )}
          {calling && mark(calling)}
          {sessionPin(entry)}
          <button className="icon-button quiet" title="Remove session" aria-label={`Remove ${entry.title}`} onClick={() => void removeSession(entry)}>
            <Icon name="close" />
          </button>
          {entry.hasChanges && <FinalizeButton info={entry} onClick={() => finalizeSession(entry.id)} />}
        </div>
        {entry.id === sessionId &&
          session &&
          workerTree(shownWorkers(session).map(agent => agent.meta)).map(({ meta, depth }) => (
            <div key={meta.id} className="worker-row" style={{ '--depth': depth } as CSSProperties} data-selected={workerId === meta.id}>
              <button
                title={workerPath(meta.id)}
                onClick={() => {
                  showWorker(meta.id);
                  onLeave?.();
                }}
              >
                <StatusGlyph status={dotStatus(meta)} title={STATUS_LABEL[meta.status]} />
                <span className="ellipsis">{depth > 0 ? workerName(meta.id) : workerPath(meta.id)}</span>
              </button>
              <RemoveWorker session={session} id={meta.id} quiet />
            </div>
          ))}
        {group && expanded && <div className="session-group">{group.map(sessionItem)}</div>}
      </div>
    );
  };
  const removeProject = async (project: Project) => {
    const copies = app.sessions.some(entry => entry.projectId === project.id && entry.hasCopy) ? ' Its isolated copies are removed too: changes you have not finalized are lost.' : '';
    const choice = await askDialog({
      message: `Remove ${project.name} from Arkride?`,
      detail: `Its sessions leave this list. The folder and omp's transcripts stay on disk.${copies}`,
      buttons: ['Cancel', 'Remove project'],
      primary: 1,
    });
    if (choice === 1) void call('removeProject', project.id).then(() => leaveProject(project.id));
  };
  return (
    <nav className="sidebar" aria-label="Projects">
      <div className="sidebar-scroll" ref={scroll}>
        {activitySection('Active Sessions', activity.active)}
        {activitySection('Needs Input', activity.needsInput)}
        {activitySection('Unread', activity.unread)}
        {activitySection('Recently Completed', activity.completed)}
        {activitySection('Pinned Sessions', activity.pinned)}
        {app.peer && <PeerSidebar key={app.peer.name} peer={app.peer} />}
        {app.projects.map(project => {
          const entries = byProject.get(project.id) ?? [];
          const open = !folded.includes(project.id);
          const calling = open ? undefined : callingOf(entries);
          return (
            <section key={project.id} className="project">
              <div className="project-head" data-selected={projectId === project.id && !sessionId}>
                <button
                  className="project-fold"
                  title={open ? 'Fold sessions' : 'Expand sessions'}
                  aria-label={`Sessions of ${project.name}`}
                  aria-expanded={open}
                  disabled={!entries.length}
                  onClick={() => toggleFold(project.id)}
                >
                  <Icon name="chevron" />
                </button>
                <button className="project-name" title={project.path} onClick={() => choose(project.id)}>
                  {project.name}
                </button>
                {calling && mark(calling)}
                {!open && <OpenCount count={entries.reduce((count, entry) => count + (entry.openItems?.length ?? 0), 0)} />}
                <Menu icon="more" label={`More actions for ${project.name}`} title="More actions" className="quiet">
                  {!WEB && (
                    <button role="menuitem" onClick={() => void call('openProject', project.id)}>
                      <Icon name="folder" />
                      Open folder
                    </button>
                  )}
                  <button role="menuitem" onClick={() => archiveProject(project)}>
                    <Icon name="archive" />
                    Archive project
                  </button>
                  <hr />
                  <button role="menuitem" onClick={() => removeProject(project)}>
                    <Icon name="close" />
                    Remove project…
                  </button>
                </Menu>
                <FinalizeAll project={project} />
              </div>
              {open && roots.get(project.id)?.map(sessionItem)}
            </section>
          );
        })}
      </div>
      <QuotaPanel />
      <div className="sidebar-foot">
        <UpdateButton />
        <AddProject sidebar onLeave={onLeave} />
        <button
          className="icon-button"
          aria-label="Collapse all projects"
          title="Collapse all projects"
          disabled={!app.projects.some(project => byProject.has(project.id) && !folded.includes(project.id))}
          onClick={() => {
            collapseProjects(byProject.keys());
            scroll.current?.scrollTo(0, 0);
          }}
        >
          <Icon name="collapse" />
        </button>
        <button
          className="icon-button settings"
          aria-label="Settings"
          title="Settings"
          onClick={() => {
            onLeave?.();
            set({ settingsOpen: true });
          }}
        >
          <Icon name="settings" />
        </button>
      </div>
    </nav>
  );
}

const LAYOUTS = [
  ['main', 'Orchestrator', 'viewMain'],
  ['split', 'Both', 'viewSplit'],
  ['workers', 'Workers', 'viewWorkers'],
] as const satisfies [Layout, string, string][];

function TitleBar({ project, title, workers, layout, onMenu, onMissions }: { project?: string; title: string; workers: number; layout: Layout; onMenu?: () => void; onMissions: () => void }) {
  const sidebarHidden = useStore(state => state.sidebarHidden);
  const toggleLabel = `${sidebarHidden ? 'Show' : 'Hide'} sidebar (${MAC ? 'Cmd' : 'Ctrl'}+B)`;
  return (
    <header className="titlebar">
      {onMenu && (
        <button className="icon-button" aria-label="Projects and sessions" title="Projects and sessions" aria-haspopup="dialog" onClick={onMenu}>
          <span aria-hidden="true">☰</span>
        </button>
      )}
      <span className="brand">
        <img src={logo} alt="" width={18} height={18} />
        <span>Arkride</span>
      </span>
      {!onMenu && (
        <button className="icon-button sidebar-toggle" aria-label={toggleLabel} title={toggleLabel} onClick={toggleSidebar}>
          <Icon name="sidebar" />
        </button>
      )}
      <div className="crumbs">
        {project && (
          <>
            <span className="ellipsis crumb-project">{project}</span>
            <Icon name="chevron" />
            <span className="ellipsis crumb-title" title={title}>
              {title}
            </span>
          </>
        )}
      </div>
      <button className="missions-open" aria-haspopup="dialog" onClick={onMissions}>
        Missions
      </button>
      {workers > 0 && (
        <div className="segmented" role="group" aria-label="Show">
          {LAYOUTS.filter(([value]) => !onMenu || value !== 'split').map(([value, label, icon]) => (
            <button key={value} aria-pressed={layout === value} aria-label={label} title={label} onClick={() => set({ layout: value })}>
              <Icon name={icon} />
              <span className="segment-label">{label}</span>
              {value === 'workers' && <span className="segment-count">{workers}</span>}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}

/** A session's status mark: a tick in place of the idle one once its work is merged, or while it is being merged. */
function SessionGlyph({ entry, merged }: { entry: SessionInfo; merged?: string }) {
  if (entry.needsInput) return <StatusGlyph status="needs" title="needs you" />;
  if (entry.status === 'idle' && merged) return <StatusGlyph status="completed" title={merged} />;
  return <StatusGlyph status={entry.status} title={STATUS_LABEL[entry.status]} />;
}

const useShowProgressBars = () => useStore(state => state.app!.settings.showProgressBars !== false);

/** A thin progress track; without a `value` it is indeterminate. */
function Track({ label, value, max = 100, valuetext }: { label: string; value?: number; max?: number; valuetext?: string }) {
  return (
    <div className="progress-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={valuetext}>
      {/* Keyed, so the comet's position never carries over into the fill. */}
      <span key={value === undefined ? 'comet' : 'fill'} style={value === undefined ? undefined : ({ '--value': `${(value / max) * 100}%` } as CSSProperties)} />
    </div>
  );
}

/** An agent's own estimate, so it can go down as work is found. Without one the bar is indeterminate. */
function ProgressBar({ label, percent, atReport }: { label: string; percent?: number; atReport?: boolean }) {
  const rounded = percent === undefined ? undefined : Math.round(percent);
  return (
    <div className="progress-estimate" title={atReport ? 'Estimated progress when this report was made' : 'Estimated progress now'}>
      <Track label={label} value={percent} valuetext={rounded === undefined ? 'Estimating' : `Estimated ${rounded}%`} />
      <span className="faint">{rounded === undefined ? 'Estimating' : `${atReport ? 'At report' : 'Now'} · ${rounded}%`}</span>
    </div>
  );
}

function Plan({ session }: { session: SessionSnapshot }) {
  const bars = useShowProgressBars();
  const tasks = session.todos.flatMap(phase => phase.tasks);
  if (tasks.length === 0) return null;
  const done = tasks.filter(task => task.status === 'completed').length;
  const current = tasks.find(task => task.status === 'in_progress') ?? tasks.find(task => task.status === 'pending');
  return (
    <details className="plan">
      <summary>
        <span>
          Todo {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'} · {done} done
        </span>
        {bars && <Track label="Plan progress" value={done} max={tasks.length} />}
        <span className="faint ellipsis" title={current?.content}>
          {current?.content ?? 'All steps done'}
        </span>
      </summary>
      {session.todos.map(phase => (
        <section key={phase.name}>
          {session.todos.length > 1 && <h4>{phase.name}</h4>}
          <ul>
            {phase.tasks.map(task => (
              <li key={task.content} data-status={task.status}>
                {task.content}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}

/** omp's thinking levels as its status line writes them. */
const THINKING: Record<string, string> = { minimal: '○ min', low: '◔ low', medium: '◑ med', high: '◒ high', xhigh: '◕ xhigh', max: '◉ max', persistent: '∞' };

function ModelFacts({ model, thinking }: { model: string; thinking?: string }) {
  const name = useStore(state => state.models?.find(entry => entry.id === model)?.name) ?? shortModel(model);
  return (
    <>
      {model && (
        <span className="ellipsis" title={`Model: ${name}`}>
          ⬢ {name}
        </span>
      )}
      {thinking && (
        <span className="status-thinking" title={`Thinking level: ${thinking}`}>
          {THINKING[thinking] ?? `◒ ${thinking}`}
        </span>
      )}
    </>
  );
}

function ContextFact({ meta: { contextPercent, contextWindow } }: { meta: AgentMeta }) {
  if (contextPercent === undefined) return null;
  const used = `${contextPercent.toFixed(1)}%`;
  const size = contextWindow ? `/${formatTokens(contextWindow)}` : '';
  return (
    <span title={`Context used: ${used}${size}`} data-level={contextPercent >= 90 ? 'bad' : contextPercent >= 70 ? 'warn' : undefined}>
      ◫ {used}
      <span className="context-window">{size}</span>
    </span>
  );
}

function StatusLine({ session, isolated }: { session: SessionSnapshot; isolated?: boolean }) {
  const { meta } = session.agents[0]!;
  const { git } = session;
  const files = git?.fileCount;
  const cost = session.agents.reduce((sum, agent) => sum + agent.meta.cost, 0);
  return (
    <div className="status-line">
      <ModelFacts model={meta.model} thinking={meta.thinking} />
      {files !== undefined && (
        <span title="Files in the Git repository, ignored ones left out">
          {files.toLocaleString()} {files === 1 ? 'file' : 'files'}
        </span>
      )}
      {git && (
        <span className="status-branch ellipsis" title={isolated ? 'Isolated copy, not on a branch' : `Git branch: ${git.branch}`}>
          ⎇ {isolated ? 'isolated copy' : git.branch}
        </span>
      )}
      {git && git.dirty + git.staged + git.untracked > 0 && (
        <span className="status-git-counts" title="Changed, staged and untracked files">
          {[git.dirty && `*${git.dirty}`, git.staged && `+${git.staged}`, git.untracked && `?${git.untracked}`].filter(Boolean).join(' ')}
        </span>
      )}
      <span className="status-end">
        {meta.tokens > 0 && <span title="Tokens used by the orchestrator">🪙 {formatTokens(meta.tokens)}</span>}
        <span title="Orchestrator and workers together">💲 {formatCost(cost).slice(1)}</span>
        <ContextFact meta={meta} />
      </span>
    </div>
  );
}

const promptTime = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function ReportTime({ at }: { at: number }) {
  return (
    <time className="faint" dateTime={new Date(at).toISOString()}>
      {clockTime(at)}
    </time>
  );
}

function ReportCompletion({ at }: { at?: number }) {
  if (at === undefined) return null;
  return (
    <span className="report-completion">
      <StatusGlyph status="completed" />
      Completed <time dateTime={new Date(at).toISOString()}>{promptTime(at)}</time>
    </span>
  );
}

/** The latest report of the run under way stays in view; all of them stay one click away. */
const ProgressReports = memo(function ProgressReports({ reports, startedAt, active }: { reports: ProgressReport[]; startedAt?: number; active: boolean }) {
  const [open, setOpen] = useState(false);
  const bars = useShowProgressBars();
  const id = useId();
  const latest = reports.at(-1)!;
  const current = active && latest.startedAt === startedAt ? latest : undefined;
  return (
    <section className="reports" aria-label="Progress reports">
      <div className="reports-head">
        {current && (
          <>
            <strong>Progress report</strong>
            <ReportTime at={current.at} />
          </>
        )}
        {!open && !active && latest.startedAt === startedAt && <ReportCompletion at={latest.completedAt} />}
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          All reports ({reports.length})
        </button>
      </div>
      {/* Keyed so a newer report, or the history, starts at its top. */}
      <div key={open ? 'all' : current?.at} id={id} className="reports-body" role="group" aria-label={open ? 'Report history' : 'Latest report'} tabIndex={0} hidden={!open && !current}>
        {open
          ? [...Map.groupBy(reports.toReversed(), report => report.startedAt)].map(([start, run]) => (
              <section key={start}>
                <h3>
                  Prompt started {promptTime(start)}
                  <ReportCompletion at={run[0]!.completedAt} />
                </h3>
                {run.map(report => (
                  <article key={report.at}>
                    <ReportTime at={report.at} />
                    {bars && report.percent !== undefined && <ProgressBar label={`Progress estimate at ${clockTime(report.at)}`} percent={report.percent} atReport />}
                    <Markdown text={report.text} />
                  </article>
                ))}
              </section>
            ))
          : current && (
              <>
                {bars && current.percent !== undefined && <ProgressBar label={`Progress estimate at ${clockTime(current.at)}`} percent={current.percent} atReport />}
                <Markdown text={current.text} />
              </>
            )}
      </div>
    </section>
  );
});

function Orchestrator({ info, session }: { info: SessionInfo; session: SessionSnapshot }) {
  const { meta, items, reports } = session.agents[0]!;
  const [draft, setDraft] = useState<{ source: string; text: string }>();
  const bars = useShowProgressBars();
  const workers = shownWorkers(session);
  const commands = useCommands();
  const now = useNow(isActive(meta.status));
  const active = isActive(meta.status);
  const privatePlanner = ISOLATED_PROVIDER.test(info.planner.model);
  const [switchingPlanner, setSwitchingPlanner] = useState(false);
  const assign = async ({ planner, workers, workersOff, routing }: Assignment) => {
    // Block sends while switching into, out of or between isolated planners.
    const switching = info.planner.model !== planner.model && (privatePlanner || ISOLATED_PROVIDER.test(planner.model));
    if (switching) setSwitchingPlanner(true);
    try {
      await call('assign', info.id, planner, workers, workersOff, routing);
    } finally {
      if (switching) setSwitchingPlanner(false);
    }
  };
  const busy = workers.filter(worker => isActive(worker.meta.status));
  const { resumeAt } = meta;
  // Only once the orchestrator is done: before that the ideas are of an earlier reply.
  const suggestions = !active && !resumeAt && !session.requests.length ? info.suggestions : undefined;
  return (
    <section className="pane orchestrator" aria-label="Orchestrator">
      <div className="pane-head">
        <StatusGlyph status={session.requests.length ? 'needs' : meta.status} />
        <strong>Orchestrator</strong>
        <span className="faint ellipsis">
          {resumeAt
            ? `${meta.activity} · ${resumeAt > now ? `resumes in ${formatUntil(resumeAt - now)}` : 'resuming'}`
            : active
              ? `${meta.activity} · ${formatDuration(now - (meta.startedAt ?? now))}`
              : STATUS_LABEL[meta.status]}
        </span>
        {info.isolated && (
          <>
            <span className="spacer" />
            {info.hasCopy ? (
              <FinalizeButton info={info} onClick={() => set({ dialog: 'review' })} />
            ) : (
              <span className="faint" title="The next message works in a new isolated copy of the project">
                Finalized
              </span>
            )}
          </>
        )}
      </div>
      {bars && active && <ProgressBar label="Orchestrator progress estimate" percent={meta.progressPercent} />}
      {!!reports?.length && <ProgressReports reports={reports} startedAt={meta.startedAt} active={active} />}
      <div className="conversation">
        <Transcript
          memory={pinKey(info.id, meta.id)}
          items={items}
          workers={workers.map(worker => worker.meta)}
          empty="No messages yet"
          onDraft={
            info.mergingFiles
              ? undefined
              : next => {
                  if (draft) return notify('Save or cancel the current draft first.');
                  setDraft(next);
                }
          }
          running={meta.status === 'running' && !session.requests.length}
        />
        {(draft || !!info.openItems?.length) && <OpenItems info={info} draft={draft} cancel={() => setDraft(undefined)} />}
      </div>
      <div className="dock">
        {session.requests[0] && <Request key={session.requests[0].id} request={session.requests[0]} onAnswer={answer => void call('answer', info.id, session.requests[0]!.id, answer)} />}
        {busy.length > 0 && (
          <div className="pinned-workers" role="group" aria-label="Running workers">
            {busy.map(worker => (
              <WorkerChip key={worker.meta.id} worker={worker.meta} />
            ))}
          </div>
        )}
        {(active || !info.openItems?.length) && <Plan session={session} />}
        <Composer
          key={info.id}
          draftKey={info.id}
          autoFocus
          disabled={switchingPlanner || info.mergingFiles || (privatePlanner && info.running)}
          placeholder={
            privatePlanner
              ? 'Start a fresh isolated task (text only)'
              : info.mergingFiles
                ? 'Merging files…'
                : resumeAt
                  ? 'Send a message to try again now'
                  : active
                    ? 'Add to what it is doing'
                    : 'Tell the orchestrator what to do next'
          }
          sendLabel="Send"
          textOnly={privatePlanner}
          commands={privatePlanner ? undefined : commands}
          usesTabs={!privatePlanner}
          active={!privatePlanner && active}
          queued={session.queued}
          onUnqueue={message => call('unqueue', info.id, null, message)}
          onSend={(text, images, queue) =>
            privatePlanner
              ? call('prompt', info.id, text, [], false)
              : sendMessage({ projectId: info.projectId, sessionId: info.id, items, send: (message, attached, later) => call('prompt', info.id, message, attached, later) }, text, images, queue)
          }
          onStop={meta.status === 'running' || resumeAt ? () => void call('abort', info.id) : undefined}
          suggestions={privatePlanner ? undefined : suggestions}
        >
          <SessionModels
            running={info.running}
            projectId={info.isolated || info.mergeSources || info.mergingFiles ? undefined : info.projectId}
            assignment={info}
            onChange={next => void assign(next)}
          />
        </Composer>
        <StatusLine session={session} isolated={info.hasCopy} />
      </div>
    </section>
  );
}

/** Moves a rate-limited omp worker to another of the workers' models; nothing changes until the button is pressed. */
function SwitchModel({ sessionId, meta }: { sessionId: string; meta: AgentMeta }) {
  const session = useStore(state => state.app!.sessions.find(entry => entry.id === sessionId));
  const models = useStore(state => state.models);
  const modelsError = useStore(state => state.modelsError);
  const quota = useStore(state => state.quota);
  const [picked, setPicked] = useState('');
  const [pending, setPending] = useState(false);
  const choices = models && workerChoices(session?.workers.filter(choice => !ISOLATED_PROVIDER.test(choice.model)) ?? [], meta.model, models, quota ?? undefined, session?.routing?.disabledAccounts);
  const model = choices?.find(choice => choice.model === picked)?.model ?? choices?.[0]?.model;
  // A working one is in omp's backoff, which a new model does not cut short.
  const active = isActive(meta.status);
  const switchModel = () => {
    setPending(true);
    // `call` shows the error.
    const done = () => setPending(false);
    void call('switchWorkerModel', sessionId, meta.id, model!).then(done, done);
  };
  return (
    <div className="rate-limit" role="group" aria-label={`${workerPath(meta.id)} is rate limited`}>
      <strong className="warn-text">Rate limited</strong>
      {modelsError ? (
        <>
          <span className="error-text" role="alert">
            Could not list models: {modelsError}
          </span>
          <button onClick={() => void loadModels(true)}>Retry</button>
        </>
      ) : !choices ? (
        <span className="faint" role="status">
          Loading models…
        </span>
      ) : !choices.length ? (
        <span className="faint" role="status">
          No other worker model is available. Choose another under Workers, below the orchestrator.
        </span>
      ) : (
        <>
          <select aria-label={`New model for ${workerPath(meta.id)}`} value={model} disabled={pending} onChange={event => setPicked(event.target.value)}>
            {choices.map(choice => (
              <option key={choice.model} value={choice.model}>
                {models!.find(entry => entry.id === choice.model)!.name} ({choice.model.slice(0, choice.model.indexOf('/'))})
              </option>
            ))}
          </select>
          <button disabled={pending} onClick={switchModel}>
            {pending ? 'Switching…' : active ? 'Switch model' : 'Switch and resume'}
          </button>
          {active && <span className="faint">Applies on the next retry</span>}
        </>
      )}
    </div>
  );
}

interface WorkerProps {
  session: SessionSnapshot;
  agent: AgentSnapshot;
  /** The workers this one started. */
  workers: AgentMeta[];
  solo: boolean;
}

function Worker({ session, agent, workers, solo }: WorkerProps) {
  const { meta, items } = agent;
  const bars = useShowProgressBars();
  const sessionId = session.id;
  const pinned = useStore(state => state.pins.includes(pinKey(sessionId, meta.id)));
  const projectCommands = useCommands();
  const projectId = useStore(state => state.projectId)!;
  const info = useStore(state => state.app!.sessions.find(entry => entry.id === sessionId));
  // Open WebUI has no slash commands.
  const commands = meta.kind === 'omp' ? projectCommands : NO_COMMANDS;
  const pass = (text: string, images: ImageAttachment[], queue: boolean) => {
    const problem = commandProblem(text, commands, meta, queue);
    if (!problem) return call('messageWorker', sessionId, meta.id, text, images, queue);
    set({ error: problem });
    return Promise.reject(new Error(problem));
  };
  // Its text stays plain for Open WebUI.
  const send = (text: string, images: ImageAttachment[], queue: boolean) =>
    meta.kind === 'omp' ? sendMessage({ projectId, sessionId, worker: true, items, send: pass }, text, images, queue) : pass(text, images, queue);
  const parent = parentOf(meta.id);
  const back = parent ? `Back to ${workerPath(parent)}` : 'All workers';
  const active = isActive(meta.status);
  const now = useNow(active);
  const elapsed = meta.startedAt ? formatDuration((active ? now : (meta.endedAt ?? now)) - meta.startedAt) : '';
  // An omp worker at work still takes messages with workers off.
  const off = !!info?.workersOff && meta.kind === 'omp' && !active;
  const canMessage = meta.kind === 'webui' ? !active : !off;
  const name = workerName(meta.id);
  return (
    <article className="pane worker" data-status={meta.status} aria-label={`Worker ${workerPath(meta.id)}`}>
      <div className="pane-head">
        {solo && (
          <button className="icon-button" aria-label={back} title={back} onClick={() => showWorker(parent || null)}>
            <Icon name="back" />
          </button>
        )}
        <StatusGlyph status={dotStatus(meta)} />
        <strong className="ellipsis" title={workerPath(meta.id)}>
          {name}
        </strong>
        <span className="faint ellipsis">{active ? meta.activity : STATUS_LABEL[meta.status]}</span>
        <span className="spacer" />
        {active && (
          <button
            className="stop"
            aria-label={`Stop ${workerPath(meta.id)}`}
            title={workers.some(worker => isActive(worker.status)) ? 'Stop this worker and the ones it started' : 'Stop this worker'}
            onClick={() => void call('stopWorker', sessionId, meta.id)}
          >
            <Icon name="stop" /> Stop
          </button>
        )}
        {meta.url && (
          <button className="icon-button" aria-label="Open in Open WebUI" title="Open in Open WebUI" onClick={() => void call('openLink', meta.url!)}>
            <Icon name="external" />
          </button>
        )}
        {!solo && (
          <button className="icon-button" aria-label={`Open ${workerPath(meta.id)}`} title="Open" onClick={() => showWorker(meta.id)}>
            <Icon name="expand" />
          </button>
        )}
        <button
          className="icon-button pin"
          aria-label={`Pin ${workerPath(meta.id)}`}
          aria-pressed={pinned}
          title={pinned ? 'Unpin' : 'Pin: keep shown after it finishes'}
          onClick={() => togglePin(sessionId, meta.id)}
        >
          <Icon name="pin" />
        </button>
        <RemoveWorker session={session} id={meta.id} />
      </div>
      {bars && active && <ProgressBar label={`${workerPath(meta.id)} progress estimate`} percent={meta.progressPercent} />}
      <div className="worker-facts faint">
        <span>{meta.role}</span>
        <ModelFacts model={meta.model} thinking={meta.thinking} />
        {elapsed && <span>⏱ {elapsed}</span>}
        {meta.tokens > 0 && <span>🪙 {formatTokens(meta.tokens)}</span>}
        {meta.cost > 0 && <span>💲 {formatCost(meta.cost).slice(1)}</span>}
        <ContextFact meta={meta} />
      </div>
      <Transcript
        memory={pinKey(sessionId, meta.id)}
        items={items}
        workers={workers}
        parent={parent ? workerName(parent) : undefined}
        empty={meta.task || 'Starting'}
        running={meta.status === 'running'}
        onDecide={meta.kind === 'webui' ? (callId, approve) => void call('decide', sessionId, meta.id, callId, approve) : undefined}
      />
      {meta.kind !== 'isolated' && (
        <div className="dock">
          {meta.kind === 'omp' && meta.rateLimited && !off && !info?.mergingFiles && <SwitchModel sessionId={sessionId} meta={meta} />}
          <Composer
            key={pinKey(sessionId, meta.id)}
            draftKey={pinKey(sessionId, meta.id)}
            autoFocus={solo}
            disabled={!canMessage || info?.mergingFiles}
            placeholder={
              meta.kind === 'webui'
                ? canMessage
                  ? 'Ask a follow-up. The orchestrator will not see it'
                  : 'Wait for the answer first'
                : active
                  ? `Tell ${name} what to change`
                  : off
                    ? 'Workers are off in this session'
                    : `Send ${name} back to work`
            }
            sendLabel={`Send to ${workerPath(meta.id)}`}
            commands={workerCommands(commands, meta)}
            webui={meta.kind === 'webui'}
            active={meta.kind === 'omp' && active}
            queued={meta.queued?.map(text => ({ text, queue: 'followUp' as const }))}
            onUnqueue={message => call('unqueue', sessionId, meta.id, message)}
            onSend={send}
          />
        </div>
      )}
    </article>
  );
}

function Workers({ session }: { session: SessionSnapshot }) {
  const workerId = useStore(state => state.workerId);
  const pins = useStore(state => state.pins);
  const drafts = useStore(state => state.drafts);
  const kept = useKeptTop(session.id);
  const workers = shownWorkers(session);
  const childrenOf = (id: string) => workers.filter(worker => parentOf(worker.meta.id) === id).map(worker => worker.meta);
  const chosen = workers.find(worker => worker.meta.id === workerId);
  if (chosen) return <Worker key={chosen.meta.id} session={session} agent={chosen} workers={childrenOf(chosen.meta.id)} solo />;
  // Working ones first, then the most recent.
  const sorted = tileWorkers(session, pins, drafts).toSorted((a, b) => Number(isActive(b.meta.status)) - Number(isActive(a.meta.status)) || (b.meta.startedAt ?? 0) - (a.meta.startedAt ?? 0));
  return (
    <section className="tiles" aria-label="Workers" {...kept}>
      {sorted.map(agent => (
        <Worker key={agent.meta.id} session={session} agent={agent} workers={childrenOf(agent.meta.id)} solo={false} />
      ))}
    </section>
  );
}

const APPROVALS: [Approval, string][] = [
  ['yolo', 'Skip all questions'],
  ['write', 'Ask before commands'],
  ['always-ask', 'Ask before any change'],
];

const NEEDS_SESSION = ['clear', 'btw', 'delete', 'fork', 'copy', 'open', 'queue'];

function NewSession({ project }: { project: Project }) {
  const settings = useStore(state => state.app!.settings);
  const [assignment, setAssignment] = useState<Assignment>(() => applyModelSettings(settings.defaults, settings));
  /** Follows Settings until it is switched here, for this session only. */
  const [switched, setSwitched] = useState<boolean>();
  const selectedIsolated = hasIsolated(assignment);
  const privatePlanner = ISOLATED_PROVIDER.test(assignment.planner.model);
  const isolated = switched ?? !!settings.defaults.isolated;
  // There is nothing to clear, ask about or act on yet.
  const commands = useCommands().filter(command => !NEEDS_SESSION.includes(command.name));
  /** A session is being created; making its copy can take seconds. */
  const [creating, setCreating] = useState(false);
  const create = async (text: string, images: ImageAttachment[]) => {
    setCreating(true);
    try {
      const id = await call('createSession', project.id, { ...assignment, isolated }, text, images);
      void openSession(id);
    } finally {
      setCreating(false);
    }
  };
  const send = (text: string, images: ImageAttachment[], queue: boolean) => sendMessage({ projectId: project.id, items: [], send: create }, text, images, queue);
  const sessions = useStore(state => state.app!.sessions);
  const recent = sessions.filter(entry => entry.projectId === project.id).toSorted((a, b) => b.updatedAt - a.updatedAt);
  const merged = mergedSessions(sessions);
  /** The project's most recently used session that has ideas to offer. */
  const latest = recent.find(entry => entry.suggestions?.length);
  return (
    <section className="start">
      <h1>What should get done in {project.name}?</h1>
      <Composer
        key={project.id}
        draftKey={project.id}
        autoFocus
        placeholder={privatePlanner ? 'Start a fresh isolated task (text only)' : 'Describe the outcome'}
        sendLabel="Start session"
        textOnly={privatePlanner}
        commands={privatePlanner ? undefined : commands}
        usesTabs={!privatePlanner}
        disabled={creating}
        onSend={privatePlanner ? create : send}
        suggestions={privatePlanner ? undefined : latest?.suggestions}
        suggestionsBelow
        note={!privatePlanner && assignment.approval !== 'yolo' && !assignment.workersOff && <p className="faint">This covers the orchestrator. omp workers always run without asking.</p>}
      >
        <SessionModels projectId={project.id} assignment={{ ...assignment, isolated }} onChange={setAssignment} />
        <select aria-label="Orchestrator permissions" value={assignment.approval} onChange={event => setAssignment({ ...assignment, approval: event.target.value as Approval })}>
          {APPROVALS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="isolation"
          role="switch"
          aria-label="Isolated copy"
          aria-checked={isolated}
          disabled={creating || selectedIsolated}
          title={
            selectedIsolated
              ? 'Remove isolated providers from Orchestrator and Workers to use an isolated copy.'
              : isolated
                ? 'Isolated copy on. Changes reach the project only when you finalize. Git-ignored files and submodules are not copied, and agents can still push.'
                : `Isolated copy off. Changes go directly to ${project.path}`
          }
          onClick={() => setSwitched(!isolated)}
        >
          <Icon name="branch" />
          {creating && isolated && <span role="status">Copying…</span>}
        </button>
      </Composer>
      {recent.length > 0 && (
        <section className="recent" aria-label="Recent work">
          <h2>Recent work</h2>
          <ul>
            {recent.slice(0, 3).map(entry => (
              <li key={entry.id}>
                <button type="button" onClick={() => void openSession(entry.id)}>
                  <SessionGlyph entry={entry} merged={merged.get(entry.id)} />
                  <span className="ellipsis">{entry.title || 'New session'}</span>
                  <time className="faint" dateTime={new Date(entry.updatedAt).toISOString()}>
                    {promptTime(entry.updatedAt)}
                  </time>
                  {entry.summary && (
                    <span className="recent-summary ellipsis" title={entry.summary}>
                      {entry.summary}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

/** A transcript picture at full size; Esc or a click closes it. */
function Lightbox() {
  const image = useStore(state => state.enlarged);
  if (!image) return null;
  return (
    <dialog className="lightbox" ref={dialog => dialog?.showModal()} aria-label={image.alt || 'Image'} onClose={() => set({ enlarged: null })} onClick={event => event.currentTarget.close()}>
      <img src={image.src} alt={image.alt} />
    </dialog>
  );
}

export function App() {
  const [missions, setMissions] = useState(false);
  const app = useStore(state => state.app);
  const projectId = useStore(state => state.projectId);
  const sessionId = useStore(state => state.sessionId);
  const session = useStore(state => state.session);
  const layout = useStore(state => state.layout);
  const workerId = useStore(state => state.workerId);
  const pins = useStore(state => state.pins);
  const drafts = useStore(state => state.drafts);
  const settingsOpen = useStore(state => state.settingsOpen);
  const dialog = useStore(state => state.dialog);
  const notice = useStore(state => state.notice);
  const error = useStore(state => state.error);
  const setup = useStore(state => state.setup);
  const narrow = useSyncExternalStore(watchNarrow, () => NARROW.matches);
  const drawer = useRef<HTMLDialogElement>(null);
  const sidebarHidden = useStore(state => state.sidebarHidden);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'b') return;
      // A dialog opened from the sidebar would be unmounted with it, leaving the window blocked.
      if (document.querySelector('dialog:modal')) return;
      event.preventDefault();
      if (narrow) drawer.current?.showModal();
      else toggleSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [narrow]);
  // Opening another session retries a list that failed to load.
  useEffect(() => {
    if (projectId) void loadCommands(projectId);
  }, [projectId, sessionId]);
  if (!app) return null;

  const errorBar = error && (
    <div className="error-bar" role="alert">
      <span>{error}</span>
      <button className="icon-button" aria-label="Dismiss" onClick={() => set({ error: '' })}>
        <Icon name="close" />
      </button>
    </div>
  );
  if (setup && setup !== 'ready') {
    return (
      <>
        <Onboarding setup={setup} />
        {errorBar}
      </>
    );
  }

  const project = app.projects.find(entry => entry.id === projectId);
  const info = app.sessions.find(entry => entry.id === sessionId);
  // A hidden worker opened on its own still needs its place.
  const workers = session ? tileWorkers(session, pins, drafts).length || Number(shownWorkers(session).some(({ meta }) => meta.id === workerId)) : 0;
  // Too narrow for both: a worker opened on its own takes the place, else the orchestrator has it.
  const single = layout === 'split' ? (workerId ? 'workers' : 'main') : layout;
  const shown = workers ? (narrow ? single : layout) : 'main';

  return (
    <div className="app" data-sidebar={!narrow && sidebarHidden ? 'hidden' : undefined}>
      <TitleBar
        project={project?.name}
        title={info?.title || 'New session'}
        workers={workers}
        layout={shown}
        onMenu={narrow ? () => drawer.current?.showModal() : undefined}
        onMissions={() => setMissions(true)}
      />
      {missions && <Missions app={app} projectId={projectId ?? ''} sessionId={sessionId ?? ''} close={() => setMissions(false)} />}
      {narrow ? (
        <dialog ref={drawer} className="drawer" aria-label="Projects and sessions" onClick={event => event.target === event.currentTarget && event.currentTarget.close()}>
          <Sidebar onLeave={() => drawer.current?.close()} />
        </dialog>
      ) : sidebarHidden ? null : (
        <>
          <Sidebar />
          <SidebarResizer />
        </>
      )}
      <main className="stage" data-layout={shown}>
        {info && session && shown !== 'workers' && <Orchestrator key={info.id} info={info} session={session} />}
        {session && shown !== 'main' && <Workers session={session} />}
        {!info && project && <NewSession key={project.id} project={project} />}
        {!info && !project && (
          <section className="start">
            <h1>Add a project to begin</h1>
            <p>Pick a folder. The orchestrator and its workers will run inside it.</p>
            <AddProject />
          </section>
        )}
      </main>
      {errorBar}
      {notice && (
        <div className="error-bar notice-bar" role="status">
          {notice}
        </div>
      )}
      {settingsOpen && <Settings />}
      {dialog === 'resume' && <ResumeDialog />}
      {dialog === 'hotkeys' && <HotkeysDialog />}
      {dialog === 'advisor' && <AdvisorDialog />}
      {dialog === 'review' && info?.hasCopy && <WorkspaceReviewDialog key={info.id} info={info} />}
      <RemoveSessionDialog />
      <Lightbox />
    </div>
  );
}
