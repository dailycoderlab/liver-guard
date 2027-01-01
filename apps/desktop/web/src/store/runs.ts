import { create } from 'zustand';
import type { InputState, RunMessage, RunResult, Surface, WindowInfo } from '@/api';
import type { LogEntry, NodeRuntime } from './editor';

export type RunTaskStatus = 'running' | 'stopping' | 'done' | 'failed' | 'stopped';

export interface RunItem {
  id: string;
  scriptId: string;
  scriptName: string;
  surface: Surface;
  surfaceKey: string;
  surfaceLabel: string;
  repeat: number;
  currentRound: number;
  status: RunTaskStatus;
  inputState: InputState;
  activeNodeId: string | null;
  runtime: Record<string, NodeRuntime>;
  logs: LogEntry[];
  lastResult: RunResult | null;
  startedAt: number;
}

export interface MultiRunDraft {
  selected: boolean;
  scriptId: string;
  repeat: number;
}

const LOG_LIMIT = 2000;
let nextLogId = 1;

export function surfaceKeyOf(surface: Surface): string {
  return surface.kind === 'fullScreen' ? 'full' : `win:${surface.number}`;
}

export function isRunActive(run: Pick<RunItem, 'status'>): boolean {
  return run.status === 'running' || run.status === 'stopping';
}

export function activeRunsCount(runs: Record<string, RunItem>): number {
  let count = 0;
  for (const run of Object.values(runs)) {
    if (isRunActive(run)) count += 1;
  }
  return count;
}

export function activeRunOnSurface(runs: Record<string, RunItem>, surface: Surface): RunItem | undefined {
  const key = surfaceKeyOf(surface);
  return Object.values(runs).find((r) => r.surfaceKey === key && isRunActive(r));
}

/** Return the active run on `surfaceKey`, or the most recent finished run for it. */
export function latestRunForSurface(runs: Record<string, RunItem>, order: string[], surfaceKey: string): RunItem | undefined {
  let fallback: RunItem | undefined;
  for (const id of order) {
    const run = runs[id];
    if (!run || run.surfaceKey !== surfaceKey) continue;
    if (isRunActive(run)) return run;
    if (!fallback) fallback = run;
  }
  return fallback;
}

/** Resolve checked, idle window rows from `windows` + `drafts` into launch items. */
export function selectedMultiLaunchItems(
  windows: WindowInfo[],
  drafts: Record<string, MultiRunDraft>,
  runs: Record<string, RunItem>,
): { surface: Surface; surfaceLabel: string; scriptId: string; repeat: number }[] {
  const items: { surface: Surface; surfaceLabel: string; scriptId: string; repeat: number }[] = [];
  const fullSurface: Surface = { kind: 'fullScreen' };
  const fullDraft = drafts[surfaceKeyOf(fullSurface)];
  if (fullDraft?.selected && fullDraft.scriptId && !activeRunOnSurface(runs, fullSurface)) {
    items.push({
      surface: fullSurface,
      surfaceLabel: '整个屏幕',
      scriptId: fullDraft.scriptId,
      repeat: Math.max(1, Math.round(fullDraft.repeat) || 1),
    });
  }
  for (const w of windows) {
    const surface: Surface = { kind: 'window', number: w.number };
    if (activeRunOnSurface(runs, surface)) continue;
    const draft = drafts[surfaceKeyOf(surface)];
    if (!draft?.selected || !draft.scriptId) continue;
    items.push({
      surface,
      surfaceLabel: w.label,
      scriptId: draft.scriptId,
      repeat: Math.max(1, Math.round(draft.repeat) || 1),
    });
  }
  return items;
}

interface RunsState {
  runs: Record<string, RunItem>;
  order: string[];
  focusedRunId: string | null;
  launching: boolean;
  drafts: Record<string, MultiRunDraft>;

  createRun: (input: {
    id: string;
    scriptId: string;
    scriptName: string;
    surface: Surface;
    surfaceLabel: string;
    repeat: number;
  }) => void;
  replaceRunId: (tempId: string, realId: string) => void;
  failStart: (id: string) => void;
  applyMessage: (id: string, message: RunMessage) => void;
  markStopping: (id: string) => void;
  markAllStopping: () => void;
  clearLogs: (id: string) => void;
  removeRun: (id: string) => void;
  clearFinished: () => void;
  setFocused: (id: string | null) => void;
  setLaunching: (launching: boolean) => void;
  setDraft: (surfaceKey: string, patch: Partial<MultiRunDraft>, fallback: MultiRunDraft) => void;
  setDrafts: (next: Record<string, MultiRunDraft>) => void;
}

export const useRuns = create<RunsState>()((set) => ({
  runs: {},
  order: [],
  focusedRunId: null,
  launching: false,
  drafts: {},

  createRun: ({ id, scriptId, scriptName, surface, surfaceLabel, repeat }) =>
    set((state) => {
      const item: RunItem = {
        id,
        scriptId,
        scriptName,
        surface,
        surfaceKey: surfaceKeyOf(surface),
        surfaceLabel,
        repeat: Math.max(1, Math.round(repeat) || 1),
        currentRound: 1,
        status: 'running',
        inputState: 'idle',
        activeNodeId: null,
        runtime: {},
        logs: [],
        lastResult: null,
        startedAt: Date.now(),
      };
      return {
        runs: { ...state.runs, [id]: item },
        order: [id, ...state.order.filter((existing) => existing !== id)],
        focusedRunId: id,
      };
    }),

  replaceRunId: (tempId, realId) => {
    if (tempId === realId) return;
    set((state) => {
      const item = state.runs[tempId];
      if (!item) return state;
      const runs = { ...state.runs };
      delete runs[tempId];
      runs[realId] = { ...item, id: realId };
      return {
        runs,
        order: state.order.map((id) => (id === tempId ? realId : id)),
        focusedRunId: state.focusedRunId === tempId ? realId : state.focusedRunId,
      };
    });
  },

  failStart: (id) =>
    set((state) => {
      if (!state.runs[id]) return state;
      const runs = { ...state.runs };
      delete runs[id];
      const order = state.order.filter((k) => k !== id);
      return {
        runs,
        order,
        focusedRunId: state.focusedRunId === id ? (order[0] ?? null) : state.focusedRunId,
      };
    }),

  applyMessage: (id, message) =>
    set((state) => {
      const run = state.runs[id];
      if (!run) return state;
      let next: RunItem = run;
      if (message.kind === 'node') {
        next = {
          ...run,
          activeNodeId: message.state === 'running' ? message.nodeId : run.activeNodeId,
          runtime: {
            ...run.runtime,
            [message.nodeId]: { state: message.state, score: message.score },
          },
        };
      } else if (message.kind === 'log') {
        const entry: LogEntry = {
          id: nextLogId++,
          ts: Date.now(),
          level: message.level,
          event: message.event,
          payload: message.payload,
        };
        let currentRound = run.currentRound;
        if (message.event === 'round_start' && message.payload && typeof message.payload === 'object') {
          const r = Number((message.payload as Record<string, unknown>).round);
          if (Number.isFinite(r) && r >= 1) currentRound = Math.round(r);
        }
        next = {
          ...run,
          currentRound,
          logs: [...run.logs, entry].slice(-LOG_LIMIT),
        };
      } else if (message.kind === 'input_state') {
        next = { ...run, inputState: message.state };
      } else if (message.kind === 'stopping') {
        const entry: LogEntry = {
          id: nextLogId++,
          ts: Date.now(),
          level: 'info',
          event: 'stop_requested',
          payload: { source: message.source },
        };
        next = {
          ...run,
          status: run.status === 'running' ? 'stopping' : run.status,
          logs: [...run.logs, entry].slice(-LOG_LIMIT),
        };
      } else if (message.kind === 'done') {
        next = {
          ...run,
          status: message.result.state,
          inputState: 'idle',
          activeNodeId: null,
          lastResult: message.result,
        };
      }
      return { runs: { ...state.runs, [id]: next } };
    }),

  markStopping: (id) =>
    set((state) => {
      const run = state.runs[id];
      if (!run || run.status !== 'running') return state;
      return { runs: { ...state.runs, [id]: { ...run, status: 'stopping' } } };
    }),

  markAllStopping: () =>
    set((state) => {
      let changed = false;
      const runs = { ...state.runs };
      for (const [id, run] of Object.entries(runs)) {
        if (run.status === 'running') {
          runs[id] = { ...run, status: 'stopping' };
          changed = true;
        }
      }
      return changed ? { runs } : state;
    }),

  clearLogs: (id) =>
    set((state) => {
      const run = state.runs[id];
      if (!run) return state;
      return { runs: { ...state.runs, [id]: { ...run, logs: [] } } };
    }),

  removeRun: (id) =>
    set((state) => {
      const run = state.runs[id];
      if (!run || isRunActive(run)) return state;
      const runs = { ...state.runs };
      delete runs[id];
      const order = state.order.filter((k) => k !== id);
      return {
        runs,
        order,
        focusedRunId: state.focusedRunId === id ? (order[0] ?? null) : state.focusedRunId,
      };
    }),

  clearFinished: () =>
    set((state) => {
      const runs: Record<string, RunItem> = {};
      const order: string[] = [];
      for (const id of state.order) {
        const run = state.runs[id];
        if (run && isRunActive(run)) {
          runs[id] = run;
          order.push(id);
        }
      }
      const focusedRunId = state.focusedRunId && runs[state.focusedRunId] ? state.focusedRunId : (order[0] ?? null);
      return { runs, order, focusedRunId };
    }),

  setFocused: (id) => set({ focusedRunId: id }),
  setLaunching: (launching) => set({ launching }),
  setDraft: (surfaceKey, patch, fallback) =>
    set((state) => ({
      drafts: {
        ...state.drafts,
        [surfaceKey]: { ...(state.drafts[surfaceKey] ?? fallback), ...patch },
      },
    })),
  setDrafts: (drafts) => set({ drafts }),
}));

export function hasActiveRuns(): boolean {
  return activeRunsCount(useRuns.getState().runs) > 0;
}
