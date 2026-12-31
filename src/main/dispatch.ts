import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ISOLATED_PROVIDER } from '../shared/isolated.ts';
import { isolatedCommand } from '../shared/commands.ts';
import type { AgentSnapshot, AppSnapshot, Assignment, ModelChoice, SessionInfo } from '../shared/types.ts';

interface Task {
  projectId: string;
  assignment: Assignment;
  prompt: string;
  priority: number;
}
interface Job extends Task {
  id: string;
  after: string[];
  schedule?: string;
  session?: string;
  status: 'queued' | 'starting' | 'running' | 'completed' | 'failed' | 'cancelled';
  at: number;
  reason?: string;
  result?: string;
}
interface Schedule extends Task {
  id: string;
  minutes: number;
  next: number;
  enabled: boolean;
}
interface State {
  paused: boolean;
  concurrency: number;
  limits: Record<string, number>;
  jobs: Job[];
  schedules: Schedule[];
}
export interface DispatchStatus {
  cost: number;
  unknown: number;
  running: number;
  paused: boolean;
  concurrency: number;
  limit?: number;
  jobs: Omit<Job, 'assignment' | 'projectId'>[];
  schedules: Omit<Schedule, 'assignment' | 'projectId'>[];
  sessions: { id: string; title: string; at: number; open: SessionInfo['openItems']; busy: boolean; completed: boolean; result: string }[];
}

export function lastAnswer(agent: AgentSnapshot) {
  const last = agent.items.findLast(item => item.kind === 'user' || item.kind === 'text' || item.kind === 'tool' || (item.kind === 'notice' && item.level === 'error'));
  return last?.kind === 'text' || last?.kind === 'notice' ? last : undefined;
}

interface Host {
  folder: string;
  app(): AppSnapshot;
  inspect(id: string): Promise<AgentSnapshot[]>;
  live(id: string): AgentSnapshot[] | undefined;
  busy(id: string): boolean;
  launch(projectId: string, assignment: Assignment, prompt: string, admit: () => void): Promise<string>;
}

function validate(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

function model(value: ModelChoice) {
  validate(
    value &&
      typeof value.model === 'string' &&
      !ISOLATED_PROVIDER.test(value.model) &&
      typeof value.thinking === 'string' &&
      value.model.length <= 300 &&
      /^(?:[^\s/\x00-][^\s/\x00]*\/[^\s\x00]+)?$/.test(value.model) &&
      /^[\w-]{0,40}$/.test(value.thinking) &&
      !value.thinking.startsWith('-'),
    'Invalid model choice',
  );
  return { model: value.model, thinking: value.thinking };
}

function task(app: AppSnapshot, projectId: string, assignment: Assignment, prompt: string, priority: number): Task {
  validate(
    app.projects.some(entry => entry.id === projectId),
    'Select an existing project',
  );
  validate(typeof prompt === 'string' && prompt.trim() && prompt.length <= 100_000, 'Enter a task of up to 100,000 characters');
  validate(!isolatedCommand.test(prompt.trimStart()), 'Send /isolated directly from the main composer.');
  validate([0, 1, 2].includes(priority), 'Invalid priority');
  const modes = ['always-ask', 'write', 'yolo'];
  validate(
    assignment &&
      modes.includes(assignment.approval) &&
      Array.isArray(assignment.workers) &&
      assignment.workers.length <= 100 &&
      [true, false, undefined].includes(assignment.isolated) &&
      [true, false, undefined].includes(assignment.workersOff),
    'Invalid assignment',
  );
  const { approval, workersOff, isolated } = assignment;
  validate(modes.indexOf(approval) <= modes.indexOf(app.settings.defaults.approval), 'This task asks for more access than your current approval setting');
  const workers = Array.from(assignment.workers, model);
  validate(
    workers.every(worker => worker.model),
    'Invalid worker model',
  );
  return { projectId, prompt, priority, assignment: { planner: model(assignment.planner), workers, approval, workersOff, isolated } };
}

function outcome(info: SessionInfo, agents: AgentSnapshot[]) {
  const main = agents.find(agent => agent.meta.id === 'main');
  const last = main && lastAnswer(main);
  const completed = info.status !== 'failed' && info.status !== 'aborted' && !main?.meta.rateLimited && last?.kind === 'text' && !last.live && !!last.usage;
  const reason = last?.kind === 'notice' ? last.text : 'No completed answer. Check the session.';
  return { completed, result: completed ? (info.summary || last.text).slice(0, 600) : reason.slice(0, 600) };
}

const active = (job: Job) => job.status === 'running' || job.status === 'starting';
const pending = (job: Job) => active(job) || job.status === 'queued';

/** The host owns dispatch. Persist a claim before starting work; never replay an uncertain launch. */
export class Dispatch {
  #host: Host;
  #state?: State;
  #ticking = false;
  #fault?: Error;

  constructor(host: Host) {
    this.#host = host;
  }

  get #file() {
    return join(this.#host.folder, 'dispatch.json');
  }

  get #data(): State {
    if (this.#fault) throw this.#fault;
    if (!this.#state) {
      const state: State = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, 'utf8')) : { paused: false, concurrency: 1, jobs: [], schedules: [], limits: {} };
      validate(
        Array.isArray(state.jobs) &&
          Array.isArray(state.schedules) &&
          typeof state.paused === 'boolean' &&
          state.limits &&
          Number.isInteger(state.concurrency) &&
          state.concurrency >= 1 &&
          state.concurrency <= 8,
        'Invalid dispatch file',
      );
      this.#state = state;
      for (const job of state.jobs)
        if (active(job)) {
          job.status = 'failed';
          job.reason = 'Host restarted during a run. Check the session before retrying.';
          job.at = Date.now();
        }
      this.#save();
    }
    return this.#state;
  }

  #save() {
    try {
      const temp = `${this.#file}.new`;
      const jobs = this.#state!.jobs;
      // Recurrence must not make every subsequent save grow indefinitely.
      if (jobs.length > 500) {
        let excess = jobs.reduce((n, job) => n + Number(!pending(job)), 0) - 500;
        if (excess > 0) this.#state!.jobs = jobs.filter(job => pending(job) || excess-- <= 0);
      }
      writeFileSync(temp, JSON.stringify(this.#state), { mode: 0o600 });
      renameSync(temp, this.#file);
    } catch (error) {
      this.#fault = error as Error;
      throw error;
    }
  }

  #project(id: string) {
    const app = this.#host.app();
    validate(
      app.projects.some(project => project.id === id),
      'Select an existing project',
    );
    return app.sessions.filter(session => session.projectId === id);
  }

  async #usage(projectId: string) {
    let cost = 0,
      unknown = 0,
      running = 0;
    const sessions = [];
    const estimates = new Map<string, number>();
    for (const info of this.#project(projectId)) {
      const agents = await this.#host.inspect(info.id);
      let estimate = 0;
      if (!agents.length) unknown++;
      for (const { meta } of agents) {
        if (Number.isFinite(meta.cost) && meta.cost > 0) estimate += meta.cost;
        else unknown++;
      }
      cost += estimate;
      estimates.set(info.id, estimate);
      const busy = this.#host.busy(info.id);
      if (busy) running++;
      sessions.push({ id: info.id, title: info.title, at: info.updatedAt, open: info.openItems, busy, ...outcome(info, agents) });
    }
    return { cost, unknown, running, sessions, estimates };
  }

  async #prerequisites(projectId: string, ids: string[]) {
    const list = this.#project(projectId);
    const versions = new Map<string, number>();
    for (const id of ids) {
      const info = list.find(item => item.id === id);
      validate(info, 'A prerequisite no longer exists in this project');
      if (this.#host.busy(id)) return;
      validate(outcome(info, await this.#host.inspect(id)).completed, `Prerequisite did not complete: ${info.title || id}`);
      versions.set(id, info.updatedAt);
    }
    return versions;
  }

  async #launch(input: Task, guard?: () => void) {
    const { projectId, assignment, prompt } = input;
    const limit = this.#data.limits[projectId];
    const usage = limit === undefined ? undefined : await this.#usage(projectId);
    const admit = () => {
      guard?.();
      const current = this.#data.limits[projectId];
      if (current !== undefined) {
        validate(usage, 'Project cost limit changed. Try again.');
        // The copy can take time. Recheck live usage immediately before admitting the session.
        let cost = 0;
        for (const info of this.#project(projectId)) {
          const recorded = usage.estimates.get(info.id) ?? 0;
          const live = this.#host.live(info.id);
          cost += Math.max(recorded, live?.reduce((sum, agent) => sum + (agent.meta.cost > 0 ? agent.meta.cost : 0), 0) ?? 0);
        }
        validate(cost < current, 'Project cost limit reached. Review the estimate and limit.');
      }
      task(this.#host.app(), projectId, assignment, prompt, input.priority);
    };
    admit();
    return this.#host.launch(projectId, assignment, prompt, admit);
  }

  leaveProject(projectId: string, forget: boolean) {
    const data = this.#data;
    if (forget) {
      delete data.limits[projectId];
      data.jobs = data.jobs.filter(job => job.projectId !== projectId);
      data.schedules = data.schedules.filter(schedule => schedule.projectId !== projectId);
    } else {
      for (const schedule of data.schedules) if (schedule.projectId === projectId) schedule.enabled = false;
      for (const job of data.jobs)
        if (job.projectId === projectId && pending(job)) {
          job.status = 'cancelled';
          job.at = Date.now();
        }
    }
    this.#save();
  }

  async tick(now = Date.now()) {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      const data = this.#data;
      if (!data.schedules.length && !data.jobs.some(pending)) return;
      const app = this.#host.app();
      for (const schedule of data.schedules) {
        if (!schedule.enabled) continue;
        if (!app.projects.some(project => project.id === schedule.projectId)) schedule.enabled = false;
        else if (schedule.next <= now) {
          const { projectId, assignment, prompt, priority, minutes, id } = schedule;
          const interval = minutes * 60_000;
          schedule.next += (1 + Math.floor((now - schedule.next) / interval)) * interval;
          if (!data.jobs.some(job => job.schedule === id && pending(job)))
            data.jobs.push({ id: randomUUID(), projectId, assignment, prompt, priority, after: [], schedule: id, status: 'queued', at: now });
        } else continue;
        this.#save();
      }
      for (const job of data.jobs) {
        if (job.status !== 'running') continue;
        try {
          const info = app.sessions.find(entry => entry.id === job.session);
          validate(info, 'Session no longer exists');
          if (this.#host.busy(info.id)) continue;
          const result = outcome(info, await this.#host.inspect(info.id));
          if (this.#host.busy(info.id)) continue;
          job.status = result.completed ? 'completed' : 'failed';
          if (result.completed) job.result = result.result;
          else job.reason = result.result;
        } catch (error) {
          job.status = 'failed';
          job.reason = (error as Error).message;
        }
        job.at = now;
        this.#save();
      }
      for (const job of data.jobs.filter(job => job.status === 'queued').sort((a, b) => b.priority - a.priority)) {
        if (data.paused || data.jobs.filter(active).length >= data.concurrency) break;
        try {
          const versions = await this.#prerequisites(job.projectId, job.after);
          if (!versions || data.paused || job.status !== 'queued') continue;
          job.status = 'starting';
          this.#save();
          job.session = await this.#launch(job, () => {
            validate(job.status === 'starting' && !data.paused && data.jobs.includes(job), 'Queue paused or job cancelled');
            const list = this.#project(job.projectId);
            for (const [id, version] of versions) validate(!this.#host.busy(id) && list.some(info => info.id === id && info.updatedAt === version), 'Prerequisite changed during launch');
          });
          job.status = 'running';
        } catch (error) {
          if (!pending(job)) continue;
          job.status = data.paused ? 'queued' : 'failed';
          job.reason = data.paused ? undefined : (error as Error).message;
        }
        job.at = now;
        this.#save();
      }
    } finally {
      this.#ticking = false;
    }
  }

  handlers = {
    missionStart: async (projectId: string, assignment: Assignment, prompt: string) => this.#launch(task(this.#host.app(), projectId, assignment, prompt, 1)),
    missionQueue: async (projectId: string, assignment: Assignment, prompt: string, after: string[], priority: number) => {
      const input = task(this.#host.app(), projectId, assignment, prompt, priority);
      const sessions = this.#project(projectId);
      validate(Array.isArray(after) && after.length <= 100 && Array.from(after).every(id => sessions.some(session => session.id === id)), 'Invalid prerequisite sessions');
      const id = randomUUID();
      this.#data.jobs.push({ ...input, id, after, status: 'queued', at: Date.now() });
      this.#save();
      return id;
    },
    dispatchStatus: async (projectId: string): Promise<DispatchStatus> => {
      const data = this.#data;
      const { cost, unknown, running, sessions } = await this.#usage(projectId);
      const jobs = data.jobs.filter(job => job.projectId === projectId).map(({ assignment, projectId, prompt, ...job }) => ({ ...job, prompt: prompt.split('\n', 1)[0]!.slice(0, 200) }));
      const schedules = data.schedules
        .filter(schedule => schedule.projectId === projectId)
        .map(({ assignment, projectId, prompt, ...schedule }) => ({ ...schedule, prompt: prompt.split('\n', 1)[0]!.slice(0, 200) }));
      return { cost, unknown, running, sessions, paused: data.paused, concurrency: data.concurrency, limit: data.limits[projectId], jobs, schedules };
    },
    dispatchPause: async (paused: boolean) => {
      validate(typeof paused === 'boolean', 'Invalid pause setting');
      this.#data.paused = paused;
      this.#save();
    },
    dispatchConcurrency: async (count: number) => {
      validate(Number.isInteger(count) && count >= 1 && count <= 8, 'Choose 1–8 concurrent jobs');
      this.#data.concurrency = count;
      this.#save();
    },
    dispatchLimit: async (projectId: string, usd: number | null) => {
      this.#project(projectId);
      validate(usd === null || (Number.isFinite(usd) && usd >= 0), 'Invalid USD limit');
      if (usd === null) delete this.#data.limits[projectId];
      else this.#data.limits[projectId] = usd;
      this.#save();
    },
    dispatchCancel: async (id: string) => {
      const job = this.#data.jobs.find(job => job.id === id);
      validate(job && (job.status === 'queued' || job.status === 'starting'), 'Only unstarted jobs can be cancelled. Stop running work in its session.');
      job.status = 'cancelled';
      job.at = Date.now();
      this.#save();
    },
    dispatchSchedule: async (projectId: string, assignment: Assignment, prompt: string, priority: number, minutes: number) => {
      const input = task(this.#host.app(), projectId, assignment, prompt, priority);
      validate(Number.isInteger(minutes) && minutes >= 1 && minutes <= 525600, 'Choose a whole interval between 1 minute and 1 year');
      input.assignment.isolated = true;
      const id = randomUUID();
      this.#data.schedules.push({ ...input, id, minutes, enabled: true, next: Date.now() + minutes * 60_000 });
      this.#save();
      return id;
    },
    dispatchScheduleAction: async (id: string, action: 'enable' | 'disable' | 'remove') => {
      const data = this.#data;
      const schedule = data.schedules.find(entry => entry.id === id);
      validate(schedule && ['enable', 'disable', 'remove'].includes(action), 'Invalid schedule or action');
      if (action === 'enable') {
        this.#project(schedule.projectId);
        schedule.enabled = true;
        schedule.next = Date.now() + schedule.minutes * 60_000;
      } else {
        schedule.enabled = false;
        if (action === 'remove') data.schedules = data.schedules.filter(entry => entry !== schedule);
        for (const job of data.jobs) if (job.schedule === id && pending(job) && job.status !== 'running') job.status = 'cancelled';
      }
      this.#save();
    },
  };
}
