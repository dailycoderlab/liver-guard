// Operations that touch the backend. Components call these; the stores stay pure.

import { backend, type Surface } from '@/api';
import { confirmDialog, promptDialog } from '@/components/Dialogs';
import type { IrDoc } from '@/ir/model';
import { checkSurface } from '@/lib/surface';
import { saveCurrent, useEditor } from './editor';
import { activeRunOnSurface, activeRunsCount, hasActiveRuns, selectedMultiLaunchItems, useRuns, type RunItem } from './runs';
import { useUi } from './ui';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error));

/** Run `task`, surfacing a failure as a toast instead of an unhandled rejection. */
export async function guarded<T>(task: () => Promise<T>): Promise<T | undefined> {
  try {
    return await task();
  } catch (error) {
    useUi.getState().notify(messageOf(error), 'error');
    return undefined;
  }
}

/** Reload the list of windows the surface picker offers. */
export async function refreshWindows() {
  const windows = await guarded(() => backend.listWindows());
  if (windows) useUi.getState().set({ windows });
  return windows;
}

let attentionTimer: ReturnType<typeof setTimeout> | undefined;

/** Draw the eye to the surface picker in the top bar. */
function flashSurfacePicker() {
  clearTimeout(attentionTimer);
  useUi.getState().set({ surfaceAttention: true });
  attentionTimer = setTimeout(() => useUi.getState().set({ surfaceAttention: false }), 2000);
}

/**
 * The surface to run, preview or probe on, or `null` after telling the user what is wrong: nothing
 * chosen yet, or a chosen window that has since closed (a reopened window gets a new id).
 */
export async function requireSurface(): Promise<Surface | null> {
  const { surface, setSurface } = useEditor.getState();
  const notify = useUi.getState().notify;
  if (!surface) {
    notify('请先在顶部选择运行窗口（整个屏幕或某个应用窗口）', 'error');
    flashSurfacePicker();
    return null;
  }
  if (surface.kind === 'window') {
    const windows = await refreshWindows();
    if (windows && checkSurface(surface, windows) === 'gone') {
      setSurface(null);
      notify('所选窗口已经不存在（窗口关闭或重开后编号会变），请在顶部重新选择', 'error');
      flashSurfacePicker();
      return null;
    }
  }
  return surface;
}

export async function refreshScripts() {
  const scripts = await guarded(() => backend.listScripts());
  if (scripts) useUi.getState().set({ scripts });
}

/** Ask what to do with unsaved edits. Returns false when the user cancels. */
export async function resolveUnsaved(): Promise<boolean> {
  const { dirty, scriptName } = useEditor.getState();
  if (!dirty) return true;
  const answer = await confirmDialog({ title: '有未保存的修改', message: `「${scriptName}」有尚未保存的修改。`, confirmText: '保存', altText: '不保存' });
  if (answer === false) return false;
  if (answer === true) return (await guarded(async () => (await saveCurrent(), true))) ?? false;
  return true;
}

export async function save() {
  const state = useEditor.getState();
  if (!state.scriptId) return;
  if (await guarded(async () => (await saveCurrent(), true))) useUi.getState().notify('已保存');
}

export async function openScript(id: string) {
  if (id === useEditor.getState().scriptId) return;
  if (!(await resolveUnsaved())) return;
  const record = await guarded(() => backend.getScript(id));
  if (record) {
    useEditor.getState().loadScript(record.id, record.name, record.ir);
    useUi.getState().set({ probeRows: null });
  }
}

export async function createScript() {
  const name = await promptDialog({ title: '新建脚本', label: '脚本名称', confirmText: '创建' });
  if (!name || !(await resolveUnsaved())) return;
  const record = await guarded(() => backend.createScript(name));
  if (!record) return;
  useEditor.getState().loadScript(record.id, record.name, record.ir);
  await refreshScripts();
}

export async function renameScript(id: string, current: string) {
  const name = await promptDialog({ title: '重命名脚本', initial: current, confirmText: '重命名' });
  if (!name || name === current) return;
  if (await guarded(async () => (await backend.renameScript(id, name), true))) {
    const state = useEditor.getState();
    if (state.scriptId === id) useEditor.setState({ scriptName: name, meta: { ...state.meta, name } });
    await refreshScripts();
  }
}

/** Copy a script. The copy is made from the saved file, so open edits are saved (or knowingly left out) first. */
export async function duplicateScript(id: string, current: string) {
  const name = await promptDialog({ title: '复制脚本', label: '新脚本名称', initial: `${current} 副本`, confirmText: '复制' });
  if (!name) return;
  if (id === useEditor.getState().scriptId && !(await resolveUnsaved())) return;
  const record = await guarded(() => backend.duplicateScript(id, name));
  if (!record) return;
  await refreshScripts();
  useUi.getState().notify(`已复制为「${record.name}」`);
}

/** Save a script (and its template images) to a file. The file holds the saved version. */
export async function exportScript(id: string) {
  if (id === useEditor.getState().scriptId && !(await resolveUnsaved())) return;
  const where = await guarded(() => backend.exportScript(id));
  if (where) useUi.getState().notify(`已导出到 ${where}`);
}

/** Add a script from an exported file as a new script; it never replaces an existing one. */
export async function importScript() {
  const record = await guarded(() => backend.importScript());
  if (!record) return;
  await refreshScripts();
  useUi.getState().notify(`已导入「${record.name}」`);
}

export async function deleteScript(id: string, name: string) {
  if (!(await confirmDialog({ title: '删除脚本', message: `确定删除「${name}」？此操作不可撤销。`, confirmText: '删除', danger: true }))) return;
  if (await guarded(async () => (await backend.deleteScript(id), true))) {
    if (useEditor.getState().scriptId === id) useEditor.getState().close();
    await refreshScripts();
  }
}

/** Let the user choose an image file; resolves null when they cancel. */
function pickImageFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/bmp';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Upload a screenshot and hand it to the 画面 panel, where it is boxed like a captured frame. */
export async function uploadImage() {
  if (!useEditor.getState().scriptId) return;
  const file = await pickImageFile();
  if (!file) return;
  const packet = await guarded(() => backend.loadImage(file));
  if (packet) useUi.getState().set({ pendingFrame: packet, liveDialogOpen: true });
}

/** Validate the open script; true when it has no errors. */
export async function validateNow(): Promise<boolean> {
  const state = useEditor.getState();
  const problems = await guarded(() => backend.validate(state.toIr()));
  if (!problems) return false;
  state.setProblems(problems);
  const errors = problems.filter((p) => p.severity === 'error').length;
  if (problems.length) useUi.getState().set({ bottomTab: 'problems', bottomOpen: true });
  else useUi.getState().notify('校验通过');
  return errors === 0;
}

let nextTempRunSeq = 1;

export function labelForSurface(surface: Surface): string {
  if (surface.kind === 'fullScreen') return '整个屏幕';
  const found = useUi.getState().windows.find((w) => w.number === surface.number);
  return found?.label ?? `窗口 #${surface.number}`;
}

export interface LaunchTaskSpec {
  scriptId: string;
  scriptName: string;
  ir: IrDoc;
  surface: Surface;
  surfaceLabel: string;
  repeat: number;
  hideOnRun?: boolean;
  sendWebhook?: boolean;
}

async function startSingleTask(spec: LaunchTaskSpec): Promise<boolean> {
  const rounds = Math.max(1, Math.round(spec.repeat) || 1);
  const tempId = `pending-${nextTempRunSeq++}`;
  let currentId = tempId;
  useRuns.getState().createRun({
    id: tempId,
    scriptId: spec.scriptId,
    scriptName: spec.scriptName,
    surface: spec.surface,
    surfaceLabel: spec.surfaceLabel,
    repeat: rounds,
  });
  const realId = await guarded(() =>
    backend.runStart(
      spec.ir,
      spec.surface,
      rounds,
      (message) => useRuns.getState().applyMessage(currentId, message),
      {
        surfaceLabel: spec.surfaceLabel,
        hideOnRun: spec.hideOnRun,
        sendWebhook: spec.sendWebhook,
      },
    ),
  );
  if (!realId) {
    useRuns.getState().failStart(tempId);
    return false;
  }
  useRuns.getState().replaceRunId(tempId, realId);
  currentId = realId;
  return true;
}

/** Run the open script on the single-window surface; `repeat` walks the whole graph that many times. */
export async function runScript(repeat = 1) {
  const state = useEditor.getState();
  if (!state.scriptId || hasActiveRuns()) return;
  const surface = await requireSurface();
  if (!surface) return;
  const surfaceLabel = labelForSurface(surface);
  if (!(await validateNow())) return;
  if (state.dirty && !(await guarded(async () => (await saveCurrent(), true)))) return;
  const ir = useEditor.getState().toIr();
  useUi.getState().set({ bottomTab: 'logs', bottomOpen: true });
  await startSingleTask({
    scriptId: state.scriptId,
    scriptName: state.scriptName,
    ir,
    surface,
    surfaceLabel,
    repeat,
    hideOnRun: false,
    sendWebhook: false,
  });
}

export interface MultiWindowLaunchItem {
  surface: Surface;
  surfaceLabel: string;
  scriptId: string;
  repeat: number;
}

/** Launch multiple window tasks in parallel (1 script -> N windows or N scripts -> N windows). */
export async function runMultiTasks(items: MultiWindowLaunchItem[]): Promise<number> {
  if (items.length === 0) return 0;
  const editor = useEditor.getState();
  const irCache = new Map<string, { name: string; ir: IrDoc }>();
  const prepared: LaunchTaskSpec[] = [];
  const failures: string[] = [];

  for (const item of items) {
    if (activeRunOnSurface(useRuns.getState().runs, item.surface)) {
      failures.push(`${item.surfaceLabel}（已有运行中任务）`);
      continue;
    }
    let cached = irCache.get(item.scriptId);
    if (!cached) {
      if (editor.scriptId === item.scriptId) {
        if (editor.dirty && !(await guarded(async () => (await saveCurrent(), true)))) {
          failures.push(`${item.surfaceLabel}（保存脚本失败）`);
          continue;
        }
        cached = { name: useEditor.getState().scriptName, ir: useEditor.getState().toIr() };
      } else {
        const record = await guarded(() => backend.getScript(item.scriptId));
        if (!record) {
          failures.push(`${item.surfaceLabel}（读取脚本失败）`);
          continue;
        }
        cached = { name: record.name, ir: record.ir };
      }
      const problems = await guarded(() => backend.validate(cached!.ir));
      if (!problems || problems.some((p) => p.severity === 'error')) {
        failures.push(`${item.surfaceLabel}（脚本「${cached.name}」校验未通过）`);
        continue;
      }
      irCache.set(item.scriptId, cached);
    }
    prepared.push({
      scriptId: item.scriptId,
      scriptName: cached.name,
      ir: cached.ir,
      surface: item.surface,
      surfaceLabel: item.surfaceLabel,
      repeat: item.repeat,
    });
  }

  if (prepared.length === 0) {
    if (failures.length > 0) {
      useUi.getState().notify(`无法启动：${failures[0]}`, 'error');
    }
    return 0;
  }

  // Honour hideOnRun only once on the last launched task so earlier launches are not delayed or hidden mid-batch.
  const appConfig = await backend.getAppConfig().catch(() => null);
  const hideOnLast = appConfig?.hideOnRun ?? false;

  let startedCount = 0;
  for (let i = 0; i < prepared.length; i += 1) {
    const isLast = i === prepared.length - 1;
    const ok = await startSingleTask({
      ...prepared[i],
      hideOnRun: isLast ? hideOnLast : false,
    });
    if (ok) startedCount += 1;
  }
  if (failures.length > 0) {
    useUi.getState().notify(`已启动 ${startedCount} 个窗口，跳过 ${failures.length} 个：${failures[0]}`, 'error');
  } else if (startedCount > 1) {
    useUi.getState().notify(`已同时启动 ${startedCount} 个窗口任务`);
  }
  return startedCount;
}

/** Launch all checked rows in the multi-window console. */
export async function launchSelectedMultiRuns(): Promise<number> {
  const { drafts, runs, launching, setLaunching } = useRuns.getState();
  if (launching || hasActiveRuns()) return 0;
  const items = selectedMultiLaunchItems(useUi.getState().windows, drafts, runs);
  if (items.length === 0) {
    useUi.getState().notify('请先勾选至少一个窗口并选择要运行的脚本', 'error');
    return 0;
  }
  setLaunching(true);
  try {
    return await runMultiTasks(items);
  } finally {
    setLaunching(false);
  }
}

/** Re-run a finished run item with the latest saved version of its script. */
export async function rerunTask(run: RunItem): Promise<boolean> {
  const started = await runMultiTasks([
    {
      surface: run.surface,
      surfaceLabel: run.surfaceLabel,
      scriptId: run.scriptId,
      repeat: run.repeat,
    },
  ]);
  return started > 0;
}

export async function stopRun(runId: string) {
  const run = useRuns.getState().runs[runId];
  if (!run || run.status !== 'running') return;
  useRuns.getState().markStopping(runId);
  await guarded(() => backend.runStop(runId));
}

export async function stopAllRuns() {
  if (activeRunsCount(useRuns.getState().runs) === 0) return;
  useRuns.getState().markAllStopping();
  await guarded(() => backend.runStop());
}

export async function stopScript() {
  await stopAllRuns();
}

export async function probeNow() {
  const state = useEditor.getState();
  if (!state.scriptId || useUi.getState().probing) return;
  const surface = await requireSurface();
  if (!surface) return;
  useUi.getState().set({ probing: true, bottomTab: 'probe', bottomOpen: true });
  const rows = await guarded(() => backend.probe(state.toIr(), surface));
  useUi.getState().set({ probing: false, ...(rows ? { probeRows: rows } : {}) });
}
