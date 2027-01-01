import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, ArrowRight, CopyPlus, Download, EyeOff, Loader2, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { backend, type HubUpdateCandidate } from '@/api';
import { openScript, refreshScripts } from '@/store/actions';
import { useEditor } from '@/store/editor';
import { useHub } from '@/store/hub';
import { activeRunsCount, useRuns } from '@/store/runs';
import { useUi } from '@/store/ui';
import { Button } from './ui';

export function HubUpdateDialog({
  candidate,
  onClose,
}: {
  candidate: HubUpdateCandidate | null;
  onClose: () => void;
}) {
  const activeRuns = useRuns((s) => activeRunsCount(s.runs));
  const [busy, setBusy] = useState<'overwrite' | 'copy' | 'ignore' | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!candidate) return null;
  const running = activeRuns > 0;

  const handleOverwrite = async () => {
    if (running) return;
    setBusy('overwrite');
    setError(null);
    try {
      const updated = await backend.hubApplyUpdate(candidate.localScriptId);
      useHub.getState().clearPending(candidate.localScriptId);
      await refreshScripts();
      if (useEditor.getState().scriptId === updated.id) {
        await openScript(updated.id);
      }
      useUi.getState().notify(`已更新脚本「${updated.name}」至 v${candidate.latestVersion}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveAsNew = async () => {
    setBusy('copy');
    setError(null);
    try {
      const created = await backend.hubImport(candidate.hubId, true);
      await backend.scriptSetOrigin(candidate.localScriptId, { ignoredVersion: candidate.latestVersion });
      useHub.getState().clearPending(candidate.localScriptId);
      await refreshScripts();
      await openScript(created.id);
      useUi.getState().notify(`已另存为新脚本「${created.name}」（v${candidate.latestVersion}）`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleIgnore = async () => {
    setBusy('ignore');
    setError(null);
    try {
      await backend.scriptSetOrigin(candidate.localScriptId, { ignoredVersion: candidate.latestVersion });
      useHub.getState().clearPending(candidate.localScriptId);
      await refreshScripts();
      useUi.getState().notify(`已忽略 v${candidate.latestVersion} 更新提示`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[14%] left-1/2 z-50 flex w-[480px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        >
          <div className="flex h-11 items-center justify-between border-b border-line px-4">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold">
              <RefreshCw size={15} className="text-ok" />
              <span>广场脚本有新版本</span>
            </Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink">
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/70 px-3 py-2 text-xs">
              <span className="truncate font-medium text-ink">{candidate.localScriptName}</span>
              <div className="flex shrink-0 items-center gap-1.5 font-mono">
                <span className="text-mute">v{candidate.currentVersion}</span>
                <ArrowRight size={12} className="text-mute" />
                <span className="font-semibold text-ok">v{candidate.latestVersion}</span>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="text-[11px] font-medium text-mute">版本更新说明</div>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-line bg-canvas/60 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap text-ink">
                {candidate.changelog ? candidate.changelog : <span className="text-mute">作者未填写本次更新说明。</span>}
              </div>
            </div>

            {candidate.locallyModified && (
              <div className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>
                  检测到你在本地修改过此脚本，系统未静默覆盖。你可以选择放弃本地修改直接覆盖、将新版本另存为新脚本，或忽略此版本。
                </span>
              </div>
            )}

            {!candidate.compatible && (
              <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                该版本的 IR 协议高于或低于当前客户端版本，暂不兼容。
              </div>
            )}

            {running && (
              <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
                当前有脚本正在运行，请先停止后再覆盖更新。
              </div>
            )}

            {error && <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">{error}</div>}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
            <Button disabled={busy !== null} onClick={() => void handleIgnore()}>
              {busy === 'ignore' ? <Loader2 size={13} className="animate-spin" /> : <EyeOff size={13} />}
              忽略此版本
            </Button>
            {candidate.locallyModified && (
              <Button disabled={busy !== null || !candidate.compatible} onClick={() => void handleSaveAsNew()}>
                {busy === 'copy' ? <Loader2 size={13} className="animate-spin" /> : <CopyPlus size={13} />}
                另存为新脚本
              </Button>
            )}
            <Button
              variant="primary"
              disabled={busy !== null || !candidate.compatible || running}
              onClick={() => void handleOverwrite()}
            >
              {busy === 'overwrite' ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {candidate.locallyModified ? '覆盖本地' : '立即更新'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
