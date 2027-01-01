import { create } from 'zustand';
import { backend, type HubUpdateCandidate } from '@/api';
import { openScript, refreshScripts } from './actions';
import { useEditor } from './editor';
import { hasActiveRuns } from './runs';
import { useUi } from './ui';

interface HubStore {
  /** Pending Hub updates keyed by `localScriptId` (excluding ignored versions unless forced). */
  pendingByScript: Record<string, HubUpdateCandidate>;
  checking: boolean;
  /** Check all Hub-origin scripts; auto-applies unmodified scripts with autoUpdate enabled when idle. */
  syncHubScripts: (options?: { silent?: boolean }) => Promise<void>;
  clearPending: (localScriptId: string) => void;
}

export const useHub = create<HubStore>()((set, get) => ({
  pendingByScript: {},
  checking: false,
  async syncHubScripts(options) {
    if (get().checking) return;
    set({ checking: true });
    try {
      const allowAuto = !hasActiveRuns();
      const report = await backend.hubSyncCheck(allowAuto);
      const pendingByScript: Record<string, HubUpdateCandidate> = {};
      for (const item of report.pending) {
        if (!item.ignored) {
          pendingByScript[item.localScriptId] = item;
        }
      }
      set({ pendingByScript });

      if (report.autoUpdated.length > 0) {
        await refreshScripts();
        const editor = useEditor.getState();
        const reloaded = report.autoUpdated.find((u) => u.localScriptId === editor.scriptId);
        if (reloaded && !editor.dirty) {
          await openScript(reloaded.localScriptId);
        }
        const msg =
          report.autoUpdated.length === 1
            ? `已自动更新脚本「${report.autoUpdated[0].localScriptName}」至 v${report.autoUpdated[0].toVersion}`
            : `已自动更新 ${report.autoUpdated.length} 个广场脚本`;
        useUi.getState().notify(msg);
      } else if (!options?.silent) {
        const count = Object.keys(pendingByScript).length;
        useUi.getState().notify(count > 0 ? `发现 ${count} 个广场脚本有可用更新` : '所有广场脚本均为最新版本');
      }
    } catch (error) {
      if (!options?.silent) {
        useUi.getState().notify(error instanceof Error ? error.message : String(error), 'error');
      }
    } finally {
      set({ checking: false });
    }
  },
  clearPending: (localScriptId) =>
    set((s) => {
      if (!(localScriptId in s.pendingByScript)) return s;
      const next = { ...s.pendingByScript };
      delete next[localScriptId];
      return { pendingByScript: next };
    }),
}));
