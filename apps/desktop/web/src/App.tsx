import { useEffect } from 'react';
import { backend } from '@/api';
import { Canvas } from '@/components/Canvas';
import { confirmDialog, DialogHost } from '@/components/Dialogs';
import { ImagePreviewHost } from '@/components/ImagePreview';
import { ImportShareDialog } from '@/components/ImportShareDialog';
import { Inspector } from '@/components/Inspector';
import { LivePanel } from '@/components/LivePanel';
import { LogPanel } from '@/components/LogPanel';
import { Palette } from '@/components/Palette';
import { Splitter } from '@/components/Splitter';
import { PermissionGate } from '@/components/PermissionGate';
import { ScriptsPanel } from '@/components/ScriptsPanel';
import { TargetsPanel } from '@/components/TargetsPanel';
import { TopBar } from '@/components/TopBar';
import { UpdateDialog } from '@/components/UpdateDialog';
import { Empty } from '@/components/ui';
import { cn } from '@/lib/cn';
import { MIN_CENTER_HEIGHT, MIN_CENTER_WIDTH } from '@/lib/layout';
import { openScript, refreshScripts, resolveUnsaved, runScript, save } from '@/store/actions';
import { useEditor } from '@/store/editor';
import { useHub } from '@/store/hub';
import { useUi, type LeftTab, type RightTab } from '@/store/ui';

const LEFT_TABS: [LeftTab, string][] = [
  ['scripts', '脚本'],
  ['nodes', '节点'],
  ['targets', '目标'],
];
const RIGHT_TABS: [RightTab, string][] = [
  ['inspector', '属性'],
  ['live', '画面'],
];

function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex h-9 shrink-0 border-b border-line">
      {tabs.map(([id, label]) => (
        <button key={id} onClick={() => onChange(id)} className={cn('flex-1 border-b-2 text-xs', value === id ? 'border-accent text-ink' : 'border-transparent text-mute hover:text-ink')}>
          {label}
        </button>
      ))}
    </div>
  );
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const editing = (e.target as HTMLElement | null)?.closest('input, textarea, select');
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        void save();
      } else if (key === 'z' && !editing) {
        e.preventDefault();
        const state = useEditor.getState();
        if (state.runStatus !== 'idle') return;
        if (e.shiftKey) state.redo();
        else state.undo();
      } else if (key === 'y' && !editing) {
        e.preventDefault();
        useEditor.getState().redo();
      } else if (key === 'enter') {
        e.preventDefault();
        void runScript();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Ask before quitting with an active run or unsaved edits. */
function useCloseGuard() {
  useEffect(() => {
    if (!backend.native) {
      const onUnload = (e: BeforeUnloadEvent) => {
        if (useEditor.getState().dirty) e.preventDefault();
      };
      window.addEventListener('beforeunload', onUnload);
      return () => window.removeEventListener('beforeunload', onUnload);
    }
    let unlisten: (() => void) | undefined;
    let active = false;
    void Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/window')]).then(async ([{ listen }, { getCurrentWindow }]) => {
      const win = getCurrentWindow();
      unlisten = await listen('app-quit-requested', async () => {
        if (active) return;
        active = true;
        try {
          const { runStatus, dirty } = useEditor.getState();
          if (runStatus === 'idle' && !dirty) {
            await backend.quitApp();
            return;
          }
          // Bring the window up only when we actually need the user to confirm.
          await win.unminimize().catch(() => undefined);
          await win.show().catch(() => undefined);
          await win.setFocus().catch(() => undefined);
          if (runStatus !== 'idle') {
            const ok = await confirmDialog({
              title: '脚本正在运行',
              message: '退出 LiverGuard 会立即停止当前正在运行的脚本。确定退出？',
              confirmText: '停止并退出',
              danger: true,
            });
            if (!ok) return;
          }
          if (useEditor.getState().dirty && !(await resolveUnsaved())) return;
          await backend.quitApp();
        } finally {
          active = false;
        }
      });
    });
    return () => unlisten?.();
  }, []);
}

/** Handle `liverguard://import/<code>` and `liverguard://hub/<id>` deep links from the OS. */
function useDeepLink() {
  useEffect(() => {
    if (!backend.native) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const consume = async () => {
      const url = await backend.takePendingDeepLink().catch(() => null);
      if (url && !disposed) {
        const hubPrefix = 'liverguard://hub/';
        if (url.toLowerCase().startsWith(hubPrefix)) {
          const hubId = url.slice(hubPrefix.length).trim();
          if (!hubId) return;
          useUi.getState().notify('正在从社区广场导入脚本…');
          try {
            const imported = await backend.hubImport(hubId, true);
            if (disposed) return;
            await refreshScripts();
            await openScript(imported.id);
            useUi.getState().notify(`已从广场导入「${imported.name}」`);
          } catch (error) {
            if (!disposed) {
              useUi.getState().notify(error instanceof Error ? error.message : String(error), 'error');
            }
          }
          return;
        }
        useUi.getState().openImportShare(url);
      }
    };
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const stop = await listen('app-deep-link', () => {
        void consume();
      });
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
        await consume();
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}

export function App() {
  const leftTab = useUi((s) => s.leftTab);
  const rightTab = useUi((s) => s.rightTab);
  const bottomOpen = useUi((s) => s.bottomOpen);
  const leftWidth = useUi((s) => s.leftWidth);
  const rightWidth = useUi((s) => s.rightWidth);
  const bottomHeight = useUi((s) => s.bottomHeight);
  const toast = useUi((s) => s.toast);
  const importShareDialog = useUi((s) => s.importShareDialog);
  const closeImportShare = useUi((s) => s.closeImportShare);
  const set = useUi((s) => s.set);
  const scriptId = useEditor((s) => s.scriptId);
  useShortcuts();
  useCloseGuard();
  useDeepLink();

  useEffect(() => {
    if (backend.native) {
      void useHub.getState().syncHubScripts({ silent: true });
    }
  }, []);

  return (
    <PermissionGate>
      <div className="flex h-full flex-col">
        <TopBar />
        <div className="flex min-h-0 flex-1">
          <aside style={{ width: leftWidth, maxWidth: `calc(100vw - ${rightWidth + MIN_CENTER_WIDTH}px)` }} className="relative flex shrink-0 flex-col border-r border-line bg-panel">
            <Splitter edge="right" size="leftWidth" />
            <Tabs tabs={LEFT_TABS} value={leftTab} onChange={(v) => set({ leftTab: v })} />
            <div className="min-h-0 flex-1">{leftTab === 'scripts' ? <ScriptsPanel /> : leftTab === 'nodes' ? scriptId ? <Palette /> : <Empty>先打开一个脚本</Empty> : <TargetsPanel />}</div>
          </aside>

          <main className="flex min-w-0 flex-1 flex-col">
            {scriptId ? (
              <>
                <div className="min-h-0 flex-1">
                  <Canvas />
                </div>
              </>
            ) : (
              <Empty>
                <div>
                  <div className="mb-1 text-base text-ink">从左侧选择或新建一个脚本</div>
                  <div>脚本是一张流程图：拖入节点、连线，用「是 / 否」「出现 / 超时」控制走向。</div>
                </div>
              </Empty>
            )}
            {bottomOpen ? (
              <div style={{ height: bottomHeight, maxHeight: `calc(100vh - ${MIN_CENTER_HEIGHT + 40}px)` }} className="relative shrink-0 border-t border-line bg-panel">
                <Splitter edge="top" size="bottomHeight" />
                <LogPanel />
              </div>
            ) : (
              <button className="h-7 shrink-0 border-t border-line bg-panel text-xs text-mute hover:text-ink" onClick={() => set({ bottomOpen: true })}>
                展开日志面板
              </button>
            )}
          </main>

          <aside style={{ width: rightWidth, maxWidth: `calc(100vw - ${leftWidth + MIN_CENTER_WIDTH}px)` }} className="relative flex shrink-0 flex-col border-l border-line bg-panel">
            <Splitter edge="left" size="rightWidth" />
            <Tabs tabs={RIGHT_TABS} value={rightTab} onChange={(v) => set({ rightTab: v })} />
            <div className="min-h-0 flex-1">
              <div className={cn('h-full', rightTab !== 'inspector' && 'hidden')}>{scriptId ? <Inspector /> : <Empty>先打开一个脚本</Empty>}</div>
              <div className={cn('h-full', rightTab !== 'live' && 'hidden')}>
                <LivePanel active={rightTab === 'live'} />
              </div>
            </div>
          </aside>
        </div>
      </div>
      {toast && (
        <div className={cn('fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg border px-4 py-2 shadow-xl', toast.tone === 'error' ? 'border-danger/60 bg-danger text-white' : 'border-line bg-raised text-ink')}>{toast.text}</div>
      )}
      <DialogHost />
      <ImagePreviewHost />
      <UpdateDialog />
      <ImportShareDialog
        open={importShareDialog.open}
        initialInput={importShareDialog.initialInput}
        triggerNonce={importShareDialog.nonce}
        onOpenChange={(open) => {
          if (!open) closeImportShare();
        }}
      />
    </PermissionGate>
  );
}
