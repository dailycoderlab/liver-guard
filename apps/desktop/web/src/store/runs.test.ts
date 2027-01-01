import { beforeEach, describe, expect, it } from 'vitest';
import { activeRunOnSurface, activeRunsCount, useRuns } from './runs';

describe('useRuns store', () => {
  beforeEach(() => {
    useRuns.setState({ runs: {}, order: [], focusedRunId: null, launching: false, drafts: {} });
  });

  it('tracks concurrent runs independently across windows', () => {
    const store = useRuns.getState();
    store.createRun({
      id: 'r1',
      scriptId: 's1',
      scriptName: '日常',
      surface: { kind: 'window', number: 101 },
      surfaceLabel: 'Game #101',
      repeat: 5,
    });
    store.createRun({
      id: 'r2',
      scriptId: 's2',
      scriptName: '领奖',
      surface: { kind: 'window', number: 102 },
      surfaceLabel: 'Game #102',
      repeat: 1,
    });

    expect(activeRunsCount(useRuns.getState().runs)).toBe(2);
    expect(useRuns.getState().focusedRunId).toBe('r2');
    expect(activeRunOnSurface(useRuns.getState().runs, { kind: 'window', number: 101 })?.id).toBe('r1');

    useRuns.getState().applyMessage('r1', { kind: 'input_state', state: 'waitingLock' });
    useRuns.getState().applyMessage('r2', { kind: 'input_state', state: 'injecting' });
    useRuns.getState().applyMessage('r1', { kind: 'log', level: 'info', event: 'round_start', payload: { round: 3, total: 5 } });

    expect(useRuns.getState().runs.r1.inputState).toBe('waitingLock');
    expect(useRuns.getState().runs.r1.currentRound).toBe(3);
    expect(useRuns.getState().runs.r2.inputState).toBe('injecting');

    useRuns.getState().applyMessage('r2', {
      kind: 'done',
      runId: 'r2',
      result: { state: 'done', stepCount: 4, errorCode: null, errorMsg: null, errorNode: null, startedAt: 1, endedAt: 2 },
    });
    expect(activeRunsCount(useRuns.getState().runs)).toBe(1);
    expect(useRuns.getState().runs.r2.status).toBe('done');
    expect(useRuns.getState().runs.r2.inputState).toBe('idle');

    useRuns.getState().clearFinished();
    expect(useRuns.getState().order).toEqual(['r1']);
    expect(useRuns.getState().focusedRunId).toBe('r1');
  });

  it('remaps temporary client run id to backend run id without losing messages', () => {
    useRuns.getState().createRun({
      id: 'tmp-1',
      scriptId: 's1',
      scriptName: '日常',
      surface: { kind: 'window', number: 101 },
      surfaceLabel: 'Game #101',
      repeat: 1,
    });
    useRuns.getState().applyMessage('tmp-1', { kind: 'node', nodeId: 'n1', state: 'running' });
    useRuns.getState().replaceRunId('tmp-1', 'real-1');

    expect(useRuns.getState().runs['tmp-1']).toBeUndefined();
    expect(useRuns.getState().runs['real-1']?.activeNodeId).toBe('n1');
    expect(useRuns.getState().focusedRunId).toBe('real-1');
  });
});
