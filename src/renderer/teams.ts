import type { Assignment, ModelChoice, ModelInfo, SessionSnapshot } from '../shared/types.ts';
import { MAX_WORKERS } from '../shared/limits.ts';
import { withoutBlocks } from '../shared/suggestions.ts';

export interface Role extends ModelChoice {
  instructions: string;
}
export interface Preset {
  version: 1;
  name: string;
  planner: Role;
  workers: Role[];
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new Error('Unexpected team fields. Approval and session settings are not shareable.');
  return value as Record<string, unknown>;
}

function parseRole(input: unknown): Role {
  const { model, thinking, instructions } = fields(input, ['model', 'thinking', 'instructions']);
  if (typeof model !== 'string' || model.length > 512 || typeof thinking !== 'string' || thinking.length > 64 || typeof instructions !== 'string' || instructions.length > 4000)
    throw new Error('Each role needs a model, thinking level and instructions as text (up to 4,000 characters).');
  return { model, thinking, instructions };
}

export function parsePreset(json: string): Preset {
  if (json.length > 100000) throw new Error('Team JSON is too large.');
  const { version, name, planner, workers } = fields(JSON.parse(json), ['version', 'name', 'planner', 'workers']);
  if (version !== 1 || typeof name !== 'string' || !name.trim() || name.length > 80 || !Array.isArray(workers) || workers.length > MAX_WORKERS)
    throw new Error(`Use a version 1 team with a name (1–80 characters) and up to ${MAX_WORKERS} workers.`);
  const roles = workers.map(parseRole);
  if (new Set(roles.map(role => role.model)).size !== roles.length || roles.some(role => !role.model)) throw new Error('Choose a distinct model for each worker.');
  return { version: 1, name: name.trim(), planner: parseRole(planner), workers: roles };
}

export function teamRun(team: Preset, task: string, models: ModelInfo[]) {
  function choice({ model, thinking }: Role): ModelChoice {
    const entry = models.find(info => info.id === model);
    if ((model && !entry) || (thinking && !entry?.thinking.includes(thinking))) throw new Error(`Choose an available model and thinking level for ${model || 'the planner'}.`);
    return { model, thinking };
  }
  const assignment: Assignment = { planner: choice(team.planner), workers: team.workers.map(choice), workersOff: !team.workers.length, approval: 'always-ask', isolated: true };
  const prompt = [
    task,
    team.planner.instructions.trim() && `Planner: ${team.planner.instructions.trim()}`,
    ...team.workers.filter(worker => worker.instructions.trim()).map(worker => `When delegating to ${worker.model}, include these worker instructions: ${worker.instructions.trim()}`),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { assignment, prompt };
}

export const rubric = ['Correctness', 'Verification', 'Scope control'] as const;
export interface Entry {
  id: string;
  model: string;
  scores: number[];
}
export interface Arena {
  id: string;
  title: string;
  entries: Entry[];
  revealed: boolean;
  winner?: string;
}
export const meanScore = (scores: number[]) => (scores.length === rubric.length && scores.every(n => n >= 1 && n <= 5) ? scores.reduce((a, b) => a + b, 0) / rubric.length : undefined);

/** Compare a 4:1 input/output mix. Unknown prices are not free. Shrink sparse ratings toward neutral. */
export function rankModels(models: ModelInfo[], task: string, history: Arena[]) {
  const complex = task.length > 500 || /\b(architect\w*|design|debug|migrat\w*|refactor|reason\w*|security|race|diagnos\w*)\b|設計|架構|重構|除錯|分析/i.test(task);
  const ratings = new Map<string, { sum: number; count: number }>();
  for (const arena of history)
    for (const { model, scores } of arena.entries) {
      const score = meanScore(scores);
      if (score === undefined || !arena.revealed) continue;
      const stats = ratings.get(model) ?? { sum: 0, count: 0 };
      stats.sum += score;
      stats.count++;
      ratings.set(model, stats);
    }
  return models
    .map(model => {
      const { sum, count } = ratings.get(model.id) ?? { sum: 0, count: 0 };
      const price = model.cost ? (4 * model.cost.input + model.cost.output) / 5 : undefined;
      const reasoning = complex && model.thinking.some(level => level === 'high' || level === 'xhigh');
      const penalty = price === undefined ? 1 : Math.log1p(price) * (complex ? 0.15 : 0.6);
      const weight = (sum + 6) / (count + 2) + (reasoning ? 1 : 0) - penalty;
      return { model, price, reasoning, count, average: count ? sum / count : undefined, weight };
    })
    .sort((a, b) => b.weight - a.weight);
}

export interface ArenaResult {
  answer: string;
  cost: number;
  start?: number;
  end?: number;
  actual: string;
}
export function resultOf({ agents }: SessionSnapshot): ArenaResult {
  const { items, meta } = agents[0]!;
  const answer = items.findLast(item => item.kind === 'text' || item.kind === 'user' || (item.kind === 'notice' && item.level === 'error'));
  return {
    answer: answer && answer.kind !== 'user' && 'text' in answer ? withoutBlocks(answer.text) : '',
    cost: agents.reduce((sum, agent) => sum + agent.meta.cost, 0),
    start: meta.startedAt,
    end: meta.endedAt,
    actual: meta.model,
  };
}

export function arenaRuns(first: string, second: string, task: string, models: ModelInfo[]) {
  if (!task.trim() || !first || !second || first === second) throw new Error('Enter a task and choose two different models.');
  return [first, second].map(model => teamRun({ version: 1, name: 'Arena', planner: { model, thinking: '', instructions: '' }, workers: [] }, task, models));
}
