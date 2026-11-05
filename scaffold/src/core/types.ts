export type CompInfo = {
  id: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
};

export type ProjectMeta = {
  name: string;
  path: string;
  entry: string;
  fps: number;
  width: number;
  height: number;
};

export type FileEntry = {
  name: string;
  relPath: string;
  isDir: boolean;
  size: number;
};

export type RecentItem = {
  name: string;
  path: string;
  lastOpened: string;
};

export type SegProgress = { route: number; done: number; total: number };

export type DoctorItem = { ok: boolean; label: string; detail: string };

export type RenderProgress = {
  frame: number;
  total: number;
  stage: string;
  outPath?: string;
  done: boolean;
  error?: string;
  /** 并行时每一路的明细（串行时没有） */
  segments?: SegProgress[];
  /** 实测帧/秒 */
  speed?: number;
  /** 预计剩余秒数 */
  etaSec?: number;
  elapsedSec?: number;
  routes?: number;
};

export type Mark = { t: number; label: string };
