import type { AgentSnapshot, AppSnapshot, Assignment, SessionSnapshot } from '../shared/types.ts';

export interface MissionHost {
  folder: string;
  app(): AppSnapshot;
  snapshot(id: string): Promise<SessionSnapshot>;
  history(id: string): Promise<AgentSnapshot[]>;
  cwd(id: string): string;
  start(projectId: string, assignment: Assignment, prompt: string): Promise<string>;
}
