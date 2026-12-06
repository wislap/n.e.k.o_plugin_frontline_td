// Weighted two-phase preload coordinator (Cold Boot & Battle Deploy):
// tracks deterministic stage progress across storage, Hub 3D scene/GLB/VRM,
// battle worker/layers, WebGL shader prewarm, and steady-frame stabilization.
import { create } from 'zustand';

export type PreloadMode = 'boot' | 'battle';
type PreloadPhase = 'idle' | 'loading' | 'exiting';
export type PreloadTaskStatus = 'pending' | 'active' | 'done' | 'degraded';

type BootTaskId =
  | 'storage'
  | 'bridge_scene'
  | 'war_table_glb'
  | 'holo_props_glb'
  | 'vrm_avatar'
  | 'hub_shaders'
  | 'steady_frame';

type BattleTaskId = 'worker_snapshot' | 'battle_layers' | 'battle_shaders' | 'steady_frame';

export type PreloadTaskId = BootTaskId | BattleTaskId;

type LoadingStageKey =
  | 'loading.stage.storage'
  | 'loading.stage.bridge_scene'
  | 'loading.stage.war_table_glb'
  | 'loading.stage.holo_props_glb'
  | 'loading.stage.vrm_avatar'
  | 'loading.stage.hub_shaders'
  | 'loading.stage.worker_snapshot'
  | 'loading.stage.battle_layers'
  | 'loading.stage.battle_shaders'
  | 'loading.stage.steady_frame';

export interface PreloadTaskEntry {
  readonly id: PreloadTaskId;
  readonly weight: number;
  readonly progress: number;
  readonly status: PreloadTaskStatus;
  readonly stageKey: LoadingStageKey;
}

interface TaskSpec {
  readonly id: PreloadTaskId;
  readonly weight: number;
  readonly stageKey: LoadingStageKey;
}

const BOOT_TASK_SPECS: readonly TaskSpec[] = [
  { id: 'storage', weight: 10, stageKey: 'loading.stage.storage' },
  { id: 'bridge_scene', weight: 20, stageKey: 'loading.stage.bridge_scene' },
  { id: 'war_table_glb', weight: 20, stageKey: 'loading.stage.war_table_glb' },
  { id: 'holo_props_glb', weight: 10, stageKey: 'loading.stage.holo_props_glb' },
  { id: 'vrm_avatar', weight: 20, stageKey: 'loading.stage.vrm_avatar' },
  { id: 'hub_shaders', weight: 12, stageKey: 'loading.stage.hub_shaders' },
  { id: 'steady_frame', weight: 8, stageKey: 'loading.stage.steady_frame' },
];

const BATTLE_TASK_SPECS: readonly TaskSpec[] = [
  { id: 'worker_snapshot', weight: 25, stageKey: 'loading.stage.worker_snapshot' },
  { id: 'battle_layers', weight: 30, stageKey: 'loading.stage.battle_layers' },
  { id: 'battle_shaders', weight: 30, stageKey: 'loading.stage.battle_shaders' },
  { id: 'steady_frame', weight: 15, stageKey: 'loading.stage.steady_frame' },
];

const BOOT_ASSET_IDS: readonly BootTaskId[] = [
  'storage',
  'bridge_scene',
  'war_table_glb',
  'holo_props_glb',
  'vrm_avatar',
];

const BATTLE_ASSET_IDS: readonly BattleTaskId[] = [
  'worker_snapshot',
  'battle_layers',
  'battle_shaders',
];

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function isFinishedStatus(status: PreloadTaskStatus): boolean {
  return status === 'done' || status === 'degraded';
}

function buildTaskMap(specs: readonly TaskSpec[]): {
  readonly order: readonly PreloadTaskId[];
  readonly tasks: Readonly<Record<string, PreloadTaskEntry>>;
} {
  const order: PreloadTaskId[] = [];
  const tasks: Record<string, PreloadTaskEntry> = {};
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    if (spec === undefined) continue;
    order.push(spec.id);
    tasks[spec.id] = {
      id: spec.id,
      weight: spec.weight,
      progress: 0,
      status: i === 0 ? 'active' : 'pending',
      stageKey: spec.stageKey,
    };
  }
  return { order, tasks };
}

function computeWeightedProgress(
  order: readonly PreloadTaskId[],
  tasks: Readonly<Record<string, PreloadTaskEntry>>,
  prevProgress: number,
): number {
  let totalWeight = 0;
  let weightedSum = 0;
  for (const id of order) {
    const entry = tasks[id];
    if (entry === undefined) continue;
    totalWeight += entry.weight;
    weightedSum += entry.weight * entry.progress;
  }
  if (totalWeight <= 0) return 1;
  const raw = clamp01(weightedSum / totalWeight);
  return raw > prevProgress ? raw : prevProgress;
}

function pickActiveStageKey(
  order: readonly PreloadTaskId[],
  tasks: Readonly<Record<string, PreloadTaskEntry>>,
): LoadingStageKey {
  for (const id of order) {
    const entry = tasks[id];
    if (entry !== undefined && entry.status === 'active') {
      return entry.stageKey;
    }
  }
  for (const id of order) {
    const entry = tasks[id];
    if (entry !== undefined && !isFinishedStatus(entry.status)) {
      return entry.stageKey;
    }
  }
  const lastId = order[order.length - 1];
  const last = lastId !== undefined ? tasks[lastId] : undefined;
  return last?.stageKey ?? 'loading.stage.steady_frame';
}

function areAllFinished(
  order: readonly PreloadTaskId[],
  tasks: Readonly<Record<string, PreloadTaskEntry>>,
): boolean {
  for (const id of order) {
    const entry = tasks[id];
    if (entry === undefined || !isFinishedStatus(entry.status)) {
      return false;
    }
  }
  return order.length > 0;
}

export function areBootAssetsReady(tasks: Readonly<Record<string, PreloadTaskEntry>>): boolean {
  for (const id of BOOT_ASSET_IDS) {
    const entry = tasks[id];
    if (entry === undefined || !isFinishedStatus(entry.status)) {
      return false;
    }
  }
  return true;
}

export function areBattleAssetsReady(tasks: Readonly<Record<string, PreloadTaskEntry>>): boolean {
  for (const id of BATTLE_ASSET_IDS) {
    const entry = tasks[id];
    if (entry === undefined || !isFinishedStatus(entry.status)) {
      return false;
    }
  }
  return true;
}

export interface PreloadState {
  readonly mode: PreloadMode | null;
  readonly phase: PreloadPhase;
  readonly overlayVisible: boolean;
  readonly sessionId: number;
  readonly fast: boolean;
  readonly startedAtMs: number;
  readonly order: readonly PreloadTaskId[];
  readonly tasks: Readonly<Record<string, PreloadTaskEntry>>;
  readonly activeStageKey: LoadingStageKey;
  readonly progress: number;
  readonly forcedReason: string | null;
  beginBoot(fast?: boolean): number;
  beginBattle(fast?: boolean, deferOverlay?: boolean): number;
  revealOverlay(sessionId?: number): void;
  setFast(fast: boolean): void;
  setTaskProgress(taskId: PreloadTaskId, progress: number, sessionId?: number): void;
  completeTask(taskId: PreloadTaskId, degraded?: boolean, sessionId?: number): void;
  forceComplete(reason?: string, sessionId?: number): void;
  finishExit(sessionId?: number): void;
  dismiss(): void;
  reset(): void;
}

export const usePreloadStore = create<PreloadState>()((set, get) => ({
  mode: null,
  phase: 'idle',
  overlayVisible: false,
  sessionId: 0,
  fast: false,
  startedAtMs: 0,
  order: [],
  tasks: {},
  activeStageKey: 'loading.stage.storage',
  progress: 0,
  forcedReason: null,

  beginBoot: (fast) => {
    const state = get();
    const nextSession = state.sessionId + 1;
    const { order, tasks } = buildTaskMap(BOOT_TASK_SPECS);
    set({
      mode: 'boot',
      phase: 'loading',
      overlayVisible: true,
      sessionId: nextSession,
      fast: fast ?? state.fast,
      startedAtMs: nowMs(),
      order,
      tasks,
      activeStageKey: pickActiveStageKey(order, tasks),
      progress: 0,
      forcedReason: null,
    });
    return nextSession;
  },

  beginBattle: (fast, deferOverlay = false) => {
    const state = get();
    const nextSession = state.sessionId + 1;
    const { order, tasks } = buildTaskMap(BATTLE_TASK_SPECS);
    set({
      mode: 'battle',
      phase: 'loading',
      overlayVisible: !deferOverlay,
      sessionId: nextSession,
      fast: fast ?? state.fast,
      startedAtMs: nowMs(),
      order,
      tasks,
      activeStageKey: pickActiveStageKey(order, tasks),
      progress: 0,
      forcedReason: null,
    });
    return nextSession;
  },

  revealOverlay: (sessionId) => {
    const state = get();
    if (state.phase !== 'loading' || state.overlayVisible) return;
    if (sessionId !== undefined && state.sessionId !== sessionId) return;
    set({ overlayVisible: true });
  },

  setFast: (fast) => {
    if (get().fast !== fast) {
      set({ fast });
    }
  },

  setTaskProgress: (taskId, progress, sessionId) => {
    const state = get();
    if (state.phase !== 'loading') return;
    if (sessionId !== undefined && state.sessionId !== sessionId) return;
    const existing = state.tasks[taskId];
    if (existing === undefined || isFinishedStatus(existing.status)) return;
    const clamped = Math.min(0.99, clamp01(progress));
    const nextProgress = clamped > existing.progress ? clamped : existing.progress;
    if (nextProgress === existing.progress && existing.status === 'active') {
      return;
    }
    const nextTasks: Record<string, PreloadTaskEntry> = {
      ...state.tasks,
      [taskId]: {
        ...existing,
        progress: nextProgress,
        status: 'active',
      },
    };
    set({
      tasks: nextTasks,
      activeStageKey: pickActiveStageKey(state.order, nextTasks),
      progress: computeWeightedProgress(state.order, nextTasks, state.progress),
    });
  },

  completeTask: (taskId, degraded = false, sessionId) => {
    const state = get();
    if (state.phase !== 'loading') return;
    if (sessionId !== undefined && state.sessionId !== sessionId) return;
    const existing = state.tasks[taskId];
    if (existing === undefined || isFinishedStatus(existing.status)) return;
    const nextTasks: Record<string, PreloadTaskEntry> = {
      ...state.tasks,
      [taskId]: {
        ...existing,
        progress: 1,
        status: degraded ? 'degraded' : 'done',
      },
    };
    const allDone = areAllFinished(state.order, nextTasks);
    set({
      tasks: nextTasks,
      activeStageKey: pickActiveStageKey(state.order, nextTasks),
      progress: allDone ? 1 : computeWeightedProgress(state.order, nextTasks, state.progress),
      phase: allDone ? 'exiting' : 'loading',
    });
  },

  forceComplete: (reason = 'timeout', sessionId) => {
    const state = get();
    if (state.phase !== 'loading') return;
    if (sessionId !== undefined && state.sessionId !== sessionId) return;
    const nextTasks: Record<string, PreloadTaskEntry> = {};
    for (const id of state.order) {
      const entry = state.tasks[id];
      if (entry === undefined) continue;
      nextTasks[id] = isFinishedStatus(entry.status)
        ? entry
        : { ...entry, progress: 1, status: 'degraded' };
    }
    set({
      tasks: nextTasks,
      activeStageKey: pickActiveStageKey(state.order, nextTasks),
      progress: 1,
      phase: 'exiting',
      forcedReason: reason,
    });
  },

  finishExit: (sessionId) => {
    const state = get();
    if (state.phase !== 'exiting') return;
    if (sessionId !== undefined && state.sessionId !== sessionId) return;
    set({
      phase: 'idle',
      mode: null,
      overlayVisible: false,
    });
  },

  dismiss: () => {
    const state = get();
    if (state.phase === 'idle' && state.mode === null && !state.overlayVisible) return;
    set({
      phase: 'idle',
      mode: null,
      overlayVisible: false,
      progress: 0,
      forcedReason: null,
    });
  },

  reset: () => {
    set({
      mode: null,
      phase: 'idle',
      overlayVisible: false,
      sessionId: 0,
      fast: false,
      startedAtMs: 0,
      order: [],
      tasks: {},
      activeStageKey: 'loading.stage.storage',
      progress: 0,
      forcedReason: null,
    });
  },
}));
