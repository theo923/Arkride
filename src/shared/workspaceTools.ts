export interface CheckpointInfo {
  id: string;
  name: string;
  at: number;
  count: number;
}
export interface CheckpointComparison {
  revision: string;
  files: { path: string; action: string; from?: number; to?: number }[];
}
export interface PreviewStatus {
  cwd: string;
  command: string;
  log: string;
  url: string;
  running: boolean;
  state: string;
}
