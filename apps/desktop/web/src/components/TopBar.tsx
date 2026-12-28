import { Globe, LayoutGrid, Loader2, LogIn, Redo2, Save, ScanSearch, Settings, ShieldCheck, Undo2, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { probeNow, save, validateNow } from '@/store/actions';
import { useAuth } from '@/store/auth';
import { useEditor } from '@/store/editor';
import { useUi } from '@/store/ui';
import { RunControls } from './RunControls';
import { SettingsDialog, type SettingsTab } from './SettingsDialog';
import { SurfacePicker } from './SurfacePicker';
import { UpdateButton } from './UpdateButton';
import { Button } from './ui';

export function TopBar() {
  const name = useEditor((s) => s.scriptName);
  const scriptId = useEditor((s) => s.scriptId);
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const runStatus = useEditor((s) => s.runStatus);
  const { undo, redo, layout } = useEditor.getState();
  const probing = useUi((s) => s.probing);
  const mainView = useUi((s) => s.mainView);
  const setUi = useUi((s) => s.set);
  const user = useAuth((s) => s.user);
  const loggingIn = useAuth((s) => s.loggingIn);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('background');
  const open = !!scriptId;
  const running = runStatus !== 'idle';

  useEffect(() => {
    void useAuth.getState().init();
  }, []);

  const openSettings = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const displayName = user ? user.displayName || user.username : '';
  const initial = displayName ? displayName.slice(0, 1).toUpperCase() : '?';

  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line bg-panel px-3" data-tauri-drag-region>
      <div className="mr-3 flex min-w-0 shrink items-baseline gap-2" data-tauri-drag-region>
        <span className="text-[15px] font-semibold tracking-tight">LiverGuard</span>
        {mainView === 'editor' && open && (
          <span className="max-w-64 truncate text-mute">
            {name}
            {dirty && <span className="ml-1 text-warn" title="有未保存的修改">●</span>}
          </span>
        )}
      </div>

      <div className="mr-1 flex shrink-0 rounded-md border border-line bg-canvas p-0.5 text-xs">
        <button
          type="button"
          onClick={() => setUi({ mainView: 'editor' })}
          className={cn(
            'flex items-center gap-1 rounded px-2 py-0.5 transition-colors',
            mainView === 'editor' ? 'bg-raised font-medium text-ink' : 'text-mute hover:text-ink',
          )}
          title="切换到脚本画布编辑器"
        >
          <Workflow size={13} /> 画布
        </button>
        <button
          type="button"
          onClick={() => setUi({ mainView: 'hub' })}
          className={cn(
            'flex items-center gap-1 rounded px-2 py-0.5 transition-colors',
            mainView === 'hub' ? 'bg-raised font-medium text-ink' : 'text-mute hover:text-ink',
          )}
          title="浏览、预览并一键导入社区脚本广场"
        >
          <Globe size={13} /> 广场
        </button>
      </div>

      <Button variant="ghost" disabled={!canUndo || running} onClick={undo} title="撤销 (⌘Z)">
        <Undo2 size={15} />
      </Button>
      <Button variant="ghost" disabled={!canRedo || running} onClick={redo} title="重做 (⇧⌘Z)">
        <Redo2 size={15} />
      </Button>
      <Button variant="ghost" disabled={!open || running} onClick={layout} title="整理布局">
        <LayoutGrid size={15} /> 整理
      </Button>

      <Button variant="ghost" onClick={() => openSettings('background')} title="设置（后台运行、外观、Webhook 告警、在线服务）">
        <Settings size={15} />
        设置
      </Button>

      <div className="mx-1 h-5 w-px bg-line" />
      <SurfacePicker />
      <Button variant="ghost" disabled={!open} onClick={validateNow} title="校验脚本">
        <ShieldCheck size={15} /> 校验
      </Button>
      <Button variant="ghost" disabled={!open || running || probing} onClick={probeNow} title="在当前画面里检查每个目标能否找到">
        <ScanSearch size={15} /> 探测
      </Button>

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
        <Button disabled={!open || !dirty} onClick={save} title="保存 (⌘S)">
          <Save size={14} /> 保存
        </Button>
        <div className="mx-1 h-5 w-px bg-line" />
        <RunControls />
      </div>
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialTab={settingsTab} />
    </header>
  );
}
