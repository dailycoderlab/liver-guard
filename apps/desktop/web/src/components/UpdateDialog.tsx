import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, ArrowRight, ArrowUpCircle, Download, Loader2, X } from 'lucide-react';
import type { UpdateProgress } from '@/api';
import { useEditor } from '@/store/editor';
import { activeRunsCount, useRuns } from '@/store/runs';
import { updatableVersion, useUpdate } from '@/store/update';
import { Button } from './ui';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function updateProgressPercent(progress: UpdateProgress): number | null {
  if (progress.stage === 'installing') return 100;
  if (progress.stage === 'downloading' && progress.total && progress.total > 0) {
    return Math.min(100, Math.round((progress.downloaded / progress.total) * 100));
  }
  return null;
}

function describeProgress(progress: UpdateProgress): { label: string; detail: string | null } {
  if (progress.stage === 'connecting') {
    return { label: '正在连接更新服务器…', detail: null };
  }
  if (progress.stage === 'installing') {
    return {
      label: '下载完成，正在安装并准备重启…',
      detail: progress.total ? formatBytes(progress.total) : progress.downloaded > 0 ? formatBytes(progress.downloaded) : null,
    };
  }
  const percent = updateProgressPercent(progress);
  if (percent !== null && progress.total) {
    return {
      label: `正在下载更新… ${percent}%`,
      detail: `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`,
    };
  }
  return {
    label: '正在下载更新…',
    detail: progress.downloaded > 0 ? `已下载 ${formatBytes(progress.downloaded)}` : null,
  };
}

/** Modal showing release notes before updating and live download/install progress afterward. */
export function UpdateDialog() {
  const open = useUpdate((s) => s.dialogOpen);
  const closeDialog = useUpdate((s) => s.closeDialog);
  const state = useUpdate((s) => s.state);
  const activeRuns = useRuns((s) => activeRunsCount(s.runs));
  const dirty = useEditor((s) => s.dirty);

  const info = updatableVersion(state);
  if (!info) return null;

  const installing = state.phase === 'installing';
  const progress = installing ? state.progress : null;
  const percent = progress ? updateProgressPercent(progress) : null;
  const progressText = progress ? describeProgress(progress) : null;
  const errorMessage = state.phase === 'error' ? state.message : null;
  const runningScript = activeRuns > 0;

  const handleConfirm = () => {
    if (installing || runningScript) return;
    void useUpdate.getState().install();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12%] left-1/2 z-50 flex w-[500px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        >
          <div className="flex h-11 items-center justify-between border-b border-line px-4">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold text-ink">
              <ArrowUpCircle size={15} className="text-ok" />
              <span>发现新版本 {info.version}</span>
            </Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink" title={installing ? '收起并在后台下载' : '关闭'}>
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/70 px-3 py-2 text-xs">
              <div className="flex items-center gap-2 font-mono">
                <span className="text-mute">v{info.currentVersion}</span>
                <ArrowRight size={13} className="text-mute" />
                <span className="font-semibold text-ok">v{info.version}</span>
              </div>
              <span className="text-[11px] text-mute">{installing ? '正在更新' : '可升级'}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="text-[11px] font-medium text-mute">更新内容</div>
              <div className="max-h-60 overflow-y-auto rounded-lg border border-line bg-canvas/60 px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-ink">
                {info.notes ? info.notes : <span className="text-mute">本次更新未附带详细更新说明。</span>}
              </div>
            </div>

            {installing && progress && progressText ? (
              <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas/70 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-ink">
                    <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
                    <span>{progressText.label}</span>
                  </span>
                  {progressText.detail && <span className="shrink-0 font-mono text-[11px] text-mute">{progressText.detail}</span>}
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-raised">
                  {percent !== null ? (
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-150"
                      style={{ width: `${percent}%` }}
                    />
                  ) : (
                    <div className="h-full w-1/2 animate-pulse rounded-full bg-accent/80" />
                  )}
                </div>
                <p className="text-[11px] text-mute">下载并安装完成后，LiverGuard 会自动重启。</p>
              </div>
            ) : (
              <>
                <p className="text-[11px] leading-5 text-mute">
                  下载并安装完成后，LiverGuard 会自动重启。{dirty ? '当前脚本有未保存的修改，建议先按 ⌘S / Ctrl+S 保存后再更新。' : '未保存的修改会丢失，请先确认已保存工作。'}
                </p>
                {runningScript && (
                  <div className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>脚本正在运行，请先停止后再确认更新。</span>
                  </div>
                )}
                {errorMessage && (
                  <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs break-all text-danger">
                    更新失败：{errorMessage}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
            {installing ? (
              <Button onClick={closeDialog}>后台下载</Button>
            ) : (
              <>
                <Button onClick={closeDialog}>稍后再说</Button>
                <Button variant="primary" disabled={runningScript} onClick={handleConfirm}>
                  <Download size={13} />
                  {errorMessage ? '重试更新' : '确认更新并重启'}
                </Button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
