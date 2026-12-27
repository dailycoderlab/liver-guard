import { ArrowUpCircle, Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { backend } from '@/api';
import { useUi } from '@/store/ui';
import { updatableVersion, useUpdate } from '@/store/update';
import { updateProgressPercent } from './UpdateDialog';
import { Button } from './ui';

/** Check (if not already known) and open the update details / progress dialog. */
export async function triggerUpdateFlow(options?: { onBeforeConfirm?: () => void }) {
  const { check, openDialog } = useUpdate.getState();
  const { notify } = useUi.getState();
  let target = updatableVersion(useUpdate.getState().state);
  if (!target) {
    await check();
    const next = useUpdate.getState().state;
    target = updatableVersion(next);
    if (!target) {
      if (next.phase === 'error') notify(`检查更新失败：${next.message}`, 'error');
      else notify('已经是最新版本');
      return;
    }
  }
  options?.onBeforeConfirm?.();
  openDialog();
}

/** Top bar entry for in-app updates. Checks once at startup and renders only when a newer version is available. */
export function UpdateButton() {
  const state = useUpdate((s) => s.state);

  useEffect(() => {
    // Silent: a failed startup check (offline, no release yet) must not bother anyone.
    if (backend.native) void useUpdate.getState().check();
  }, []);

  const found = updatableVersion(state);
  if (!backend.native || !found) return null;

  const installing = state.phase === 'installing';
  const percent = installing ? updateProgressPercent(state.progress) : null;
  const title = installing
    ? percent !== null
      ? `正在更新 ${state.info.version}（${percent}%），点击查看进度`
      : `正在更新 ${state.info.version}，点击查看进度`
    : `发现新版本 ${found.version}，点击查看更新内容`;

  return (
    <Button variant="ghost" onClick={() => void triggerUpdateFlow()} title={title} className="relative">
      {installing ? <Loader2 size={15} className="animate-spin" /> : <ArrowUpCircle size={15} className="text-ok" />}
      {installing && percent !== null && <span className="font-mono text-[11px]">{percent}%</span>}
      {!installing && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-ok" />}
    </Button>
  );
}
