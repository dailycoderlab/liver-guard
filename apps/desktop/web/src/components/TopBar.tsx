import {
  Camera,
  ExternalLink,
  Globe,
  LayoutGrid,
  Loader2,
  LogIn,
  Pencil,
  Play,
  Redo2,
  RefreshCw,
  Save,
  ScanSearch,
  Settings,
  ShieldCheck,
  Square,
  Undo2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { backend } from '@/api';
import { cn } from '@/lib/cn';
import { launchSelectedMultiRuns, probeNow, refreshWindows, save, stopAllRuns, validateNow } from '@/store/actions';
import { useAuth } from '@/store/auth';
import { useEditor } from '@/store/editor';
import { activeRunsCount, isRunActive, selectedMultiLaunchItems, surfaceKeyOf, useRuns } from '@/store/runs';
import { useUi, type AppMode } from '@/store/ui';
import { RunControls } from './RunControls';
import { SettingsDialog, type SettingsTab } from './SettingsDialog';
import { SurfacePicker } from './SurfacePicker';
import { UpdateButton } from './UpdateButton';
import { Button } from './ui';

export function TopBar() {
  const mode = useUi((s) => s.mode);
  const setUi = useUi((s) => s.set);
  const windows = useUi((s) => s.windows);
  const probing = useUi((s) => s.probing);

  const name = useEditor((s) => s.scriptName);
  const scriptId = useEditor((s) => s.scriptId);
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const { undo, redo, layout } = useEditor.getState();

  const runs = useRuns((s) => s.runs);
  const drafts = useRuns((s) => s.drafts);
  const launching = useRuns((s) => s.launching);
  const activeCount = activeRunsCount(runs);
  const running = activeCount > 0;
  const allStopping = running && Object.values(runs).filter(isRunActive).every((r) => r.status === 'stopping');
  const selectedRunCount = mode === 'run' ? selectedMultiLaunchItems(windows, drafts, runs).length : 0;

  const user = useAuth((s) => s.user);
  const loggingIn = useAuth((s) => s.loggingIn);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('background');
  const open = !!scriptId;

  useEffect(() => {
    void useAuth.getState().init();
  }, []);

  const openSettings = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const openWebHub = () => {
    void backend.openWebPage('/hub').catch((e) => {
      useUi.getState().notify(e instanceof Error ? e.message : String(e), 'error');
    });
  };

  const switchMode = (next: AppMode) => {
    if (running || next === mode) return;
    if (next === 'run') {
      // Carry over the edited script + picked window when nothing is checked yet in 运行 mode.
      const editor = useEditor.getState();
      const currentDrafts = useRuns.getState().drafts;
      const hasAnyChecked = Object.values(currentDrafts).some((d) => d.selected);
      if (!hasAnyChecked && editor.surface && editor.scriptId) {
        const key = surfaceKeyOf(editor.surface);
        const defaultRepeat = Math.max(1, useUi.getState().repeatCount || 5);
        useRuns.getState().setDraft(
          key,
          { selected: true, scriptId: editor.scriptId, repeat: currentDrafts[key]?.repeat || defaultRepeat },
          { selected: true, scriptId: editor.scriptId, repeat: defaultRepeat },
        );
      }
    }
    setUi({ mode: next });
  };

  const displayName = user ? user.displayName || user.username : '';
  const initial = displayName ? displayName.slice(0, 1).toUpperCase() : '?';

  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line bg-panel px-3" data-tauri-drag-region>
      <div className="mr-1.5 flex min-w-0 shrink items-center gap-2.5" data-tauri-drag-region>
        <span className="text-[15px] font-semibold tracking-tight">LiverGuard</span>
        <div
          className={cn(
            'inline-flex h-7 items-center rounded-lg border border-line bg-canvas p-0.5 text-xs',
            running && 'opacity-65',
          )}
          title={running ? '脚本运行中，停止后可切换模式' : '切换「编辑」脚本工坊或「运行」挂机控制台'}
        >
          <button
            type="button"
            disabled={running}
            onClick={() => switchMode('edit')}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md px-2.5 transition-colors disabled:cursor-not-allowed',
              mode === 'edit' ? 'bg-panel font-medium text-ink shadow-sm' : 'text-mute hover:text-ink',
            )}
          >
            <Pencil size={12} />
            编辑
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => switchMode('run')}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md px-2.5 transition-colors disabled:cursor-not-allowed',
              mode === 'run' ? 'bg-panel font-medium text-ink shadow-sm' : 'text-mute hover:text-ink',
            )}
          >
            <Play size={12} />
            运行
          </button>
        </div>
        {mode === 'edit' && open && (
          <span className="max-w-48 truncate text-xs text-mute">
            {name}
            {dirty && (
              <span className="ml-1 text-warn" title="有未保存的修改">
                ●
              </span>
            )}
          </span>
        )}
      </div>

      <Button variant="ghost" onClick={() => openSettings('background')} title="设置（后台运行、外观、Webhook 告警、在线服务）">
        <Settings size={15} />
        设置
      </Button>

      <Button variant="ghost" onClick={openWebHub} title="在系统浏览器中打开在线脚本广场，支持一键导入回桌面端">
        <Globe size={14} /> 广场 <ExternalLink size={11} className="opacity-65" />
      </Button>

      {mode === 'edit' && (
        <>
          <Button variant="ghost" disabled={!canUndo || running} onClick={undo} title="撤销">
            <Undo2 size={15} />
          </Button>
          <Button variant="ghost" disabled={!canRedo || running} onClick={redo} title="重做">
            <Redo2 size={15} />
          </Button>
          <Button variant="ghost" disabled={!open || running} onClick={layout} title="整理布局">
            <LayoutGrid size={15} /> 整理
          </Button>
          <div className="mx-1 h-5 w-px bg-line" />
          <SurfacePicker />
          <Button
            variant="ghost"
            disabled={!open}
            onClick={() => setUi({ liveDialogOpen: true })}
            title="打开大画面预览与目标截取窗口"
          >
            <Camera size={15} /> 画面
          </Button>
          <Button variant="ghost" disabled={!open} onClick={validateNow} title="校验脚本">
            <ShieldCheck size={15} /> 校验
          </Button>
          <Button variant="ghost" disabled={!open || running || probing} onClick={probeNow} title="在当前画面里检查每个目标能否找到">
            <ScanSearch size={15} /> 探测
          </Button>
        </>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        <UpdateButton />
        {user ? (
          <button
            type="button"
            onClick={() => openSettings('cloud')}
            title={`${displayName}（点击查看账号与我的分享）`}
            className="flex h-7 max-w-36 items-center gap-1.5 rounded-md border border-line/80 bg-canvas/60 px-2 text-xs text-ink transition-colors hover:border-accent"
          >
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt={displayName} className="h-4 w-4 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent/20 text-[10px] font-semibold text-accent">
                {initial}
              </span>
            )}
            <span className="truncate">{displayName}</span>
          </button>
        ) : (
          <Button
            variant="ghost"
            onClick={() => {
              if (loggingIn) useAuth.getState().cancelLogin();
              else void useAuth.getState().startLogin();
            }}
            title={loggingIn ? '等待浏览器完成登录，点击取消' : '登录账号（用于在线分享与管理我的分享）'}
          >
            {loggingIn ? <Loader2 size={14} className="animate-spin" /> : <LogIn size={14} />}
            {loggingIn ? '登录中…' : '登录'}
          </Button>
        )}

        {mode === 'edit' ? (
          <>
            <Button disabled={!open || !dirty} onClick={save} title="保存">
              <Save size={14} /> 保存
            </Button>
            <div className="mx-1 h-5 w-px bg-line" />
            <RunControls />
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={running} onClick={() => void refreshWindows()} title="刷新窗口列表">
              <RefreshCw size={14} /> 刷新窗口
            </Button>
            <div className="mx-1 h-5 w-px bg-line" />
            {running ? (
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 px-2 text-xs text-ink">
                  <span className="h-2 w-2 rounded-full bg-accent animate-pulse" />
                  运行中 {activeCount} 个窗口
                </span>
                <Button variant="danger" disabled={allStopping} onClick={() => void stopAllRuns()}>
                  <Square size={13} /> {allStopping ? '正在停止…' : activeCount === 1 ? '停止' : '全部停止'}
                </Button>
              </div>
            ) : (
              <Button
                variant="primary"
                disabled={selectedRunCount === 0 || launching}
                onClick={() => void launchSelectedMultiRuns()}
                title="启动下方表格中勾选的全部窗口任务"
              >
                <Play size={13} /> {launching ? '正在启动…' : `启动选中 (${selectedRunCount})`}
              </Button>
            )}
          </>
        )}
      </div>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialTab={settingsTab} />
    </header>
  );
}
