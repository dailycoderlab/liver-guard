import { Play, Square } from 'lucide-react';
import { runScript, stopAllRuns } from '@/store/actions';
import { useEditor } from '@/store/editor';
import { isRunActive, useRuns } from '@/store/runs';
import { Button } from './ui';

/** Edit-mode single-round debug run button; full looping & multi-window runs live in 运行 mode. */
export function RunControls() {
  const open = useEditor((s) => !!s.scriptId);
  const runs = useRuns((s) => s.runs);

  const activeRuns = Object.values(runs).filter(isRunActive);
  const activeCount = activeRuns.length;
  const allStopping = activeCount > 0 && activeRuns.every((r) => r.status === 'stopping');

  if (activeCount > 0) {
    return (
      <Button variant="danger" disabled={allStopping} onClick={() => void stopAllRuns()}>
        <Square size={13} /> {allStopping ? '正在停止…' : '停止'}
      </Button>
    );
  }

  return (
    <Button
      variant="primary"
      disabled={!open}
      onClick={() => void runScript(1)}
      title="在当前调试窗口试跑 1 次（运行前自动保存），循环或多窗口挂机请切到「运行」模式"
    >
      <Play size={13} /> 试跑
    </Button>
  );
}
