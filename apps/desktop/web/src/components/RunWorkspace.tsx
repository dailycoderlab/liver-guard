import { CheckSquare, Copy, Info, Monitor, Pencil, Square, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Surface } from '@/api';
import { cn } from '@/lib/cn';
import { openScript, refreshScripts, refreshWindows, stopRun } from '@/store/actions';
import { useEditor } from '@/store/editor';
import {
  activeRunsCount,
  isRunActive,
  latestRunForSurface,
  surfaceKeyOf,
  useRuns,
  type MultiRunDraft,
  type RunItem,
} from '@/store/runs';
import { useUi } from '@/store/ui';
import { formatLogsText, LogStream } from './LogPanel';
import { Button, Empty, NumberInput, Select } from './ui';

function phaseBadge(run: RunItem): { text: string; tone: string } {
  if (run.status === 'stopping') return { text: '停止中', tone: 'bg-warn/15 text-warn' };
  if (run.status === 'done') return { text: '已完成', tone: 'bg-ok/15 text-ok' };
  if (run.status === 'stopped') return { text: '已停止', tone: 'bg-warn/15 text-warn' };
  if (run.status === 'failed') return { text: '失败', tone: 'bg-danger/15 text-danger' };
  if (run.inputState === 'injecting') return { text: '输入中', tone: 'bg-accent/20 text-accent' };
  if (run.inputState === 'waitingLock') return { text: '等待输入锁', tone: 'bg-warn/15 text-warn' };
  return { text: '识别中', tone: 'bg-raised text-ink' };
}

interface TargetRow {
  surface: Surface;
  key: string;
  title: string;
  subtitle: string;
  label: string;
  isFullScreen?: boolean;
}

/**
 * Unified run console for single-window and multi-window execution (1->1, 1->N, N->N).
 * Users simply check however many windows they want to run.
 */
export function RunWorkspace() {
  const windows = useUi((s) => s.windows);
  const scripts = useUi((s) => s.scripts);
  const defaultRepeat = useUi((s) => s.repeatCount);
  const notify = useUi((s) => s.notify);
  const setUi = useUi((s) => s.set);

  const currentScriptId = useEditor((s) => s.scriptId);
  const runs = useRuns((s) => s.runs);
  const order = useRuns((s) => s.order);
  const drafts = useRuns((s) => s.drafts);
  const setDraft = useRuns((s) => s.setDraft);
  const setDrafts = useRuns((s) => s.setDrafts);
  const clearLogs = useRuns((s) => s.clearLogs);

  const anyRunning = activeRunsCount(runs) > 0;
  const fallbackScriptId = currentScriptId ?? scripts[0]?.id ?? '';
  const [batchScriptId, setBatchScriptId] = useState(fallbackScriptId);
  const [batchRepeat, setBatchRepeat] = useState(Math.max(1, defaultRepeat || 5));
  const [batchOwner, setBatchOwner] = useState('__all__');
  const [selectedSurfaceKey, setSelectedSurfaceKey] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(true);

  useEffect(() => {
    void refreshWindows();
    void refreshScripts();
    const onFocus = () => {
      if (activeRunsCount(useRuns.getState().runs) === 0) {
        void refreshWindows();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    if (!batchScriptId && fallbackScriptId) {
      setBatchScriptId(fallbackScriptId);
    }
  }, [batchScriptId, fallbackScriptId]);

  const sortedWindows = useMemo(
    () => [...windows].sort((a, b) => a.owner.localeCompare(b.owner) || a.label.localeCompare(b.label)),
    [windows],
  );

  const rows: TargetRow[] = useMemo(() => {
    const windowRows: TargetRow[] = sortedWindows.map((w) => {
      const surface: Surface = { kind: 'window', number: w.number };
      return {
        surface,
        key: surfaceKeyOf(surface),
        title: w.title || w.owner,
        subtitle: `${w.owner} · #${w.number}`,
        label: w.label,
      };
    });
    const full: Surface = { kind: 'fullScreen' };
    windowRows.push({
      surface: full,
      key: surfaceKeyOf(full),
      title: '整个屏幕',
      subtitle: '主显示器全屏',
      label: '整个屏幕',
      isFullScreen: true,
    });
    return windowRows;
  }, [sortedWindows]);

  const owners = useMemo(() => {
    const map = new Map<string, number>();
    for (const w of sortedWindows) {
      map.set(w.owner, (map.get(w.owner) ?? 0) + 1);
    }
    return [...map.entries()];
  }, [sortedWindows]);

  const draftFor = (key: string): MultiRunDraft =>
    drafts[key] ?? {
      selected: false,
      scriptId: batchScriptId || fallbackScriptId,
      repeat: Math.max(1, batchRepeat || defaultRepeat || 5),
    };

  const applyBatch = () => {
    if (anyRunning) return;
    const next = { ...drafts };
    for (const w of sortedWindows) {
      if (batchOwner !== '__all__' && w.owner !== batchOwner) continue;
      const key = surfaceKeyOf({ kind: 'window', number: w.number });
      next[key] = {
        selected: true,
        scriptId: batchScriptId || next[key]?.scriptId || fallbackScriptId,
        repeat: Math.max(1, Math.round(batchRepeat) || 1),
      };
    }
    setDrafts(next);
  };

  const clearSelection = () => {
    if (anyRunning) return;
    const next = { ...drafts };
    for (const key of Object.keys(next)) {
      next[key] = { ...next[key], selected: false };
    }
    setDrafts(next);
  };

  const editScript = async (scriptId: string) => {
    if (anyRunning || !scriptId) return;
    setUi({ mode: 'edit' });
    await openScript(scriptId);
  };

  // Pick the active log run: clicked row first, else the most recent run overall.
  const activeLogRun: RunItem | undefined = useMemo(() => {
    if (selectedSurfaceKey) {
      const match = latestRunForSurface(runs, order, selectedSurfaceKey);
      if (match) return match;
    }
    for (const id of order) {
      if (runs[id]) return runs[id];
    }
    return undefined;
  }, [selectedSurfaceKey, runs, order]);

  const copyActiveLogs = async () => {
    if (!activeLogRun) return;
    try {
      await navigator.clipboard.writeText(formatLogsText(activeLogRun.logs));
      notify('已复制该窗口全部日志');
    } catch {
      notify('复制失败', 'error');
    }
  };

  const selectedRowMeta = rows.find((r) => r.key === selectedSurfaceKey);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* Tip bar */}
      <div className="flex shrink-0 items-center gap-2 border-b border-line/70 bg-panel/60 px-4 py-2 text-xs text-mute">
        <Info size={14} className="shrink-0 text-accent" />
        <span>
          勾选 1 个或多个窗口即可运行：多窗口<strong className="font-medium text-ink">并行截图识别</strong>、排队使用鼠标；支持窗口重叠遮挡，但
          <strong className="font-medium text-ink">请勿最小化目标窗口</strong>，平铺排列可减少切窗闪烁。
        </span>
      </div>

      {/* Quick batch bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2.5 text-xs">
        <span className="font-medium text-mute">批量设置</span>
        <Select
          className="h-7 w-48 text-xs"
          value={batchScriptId}
          disabled={anyRunning || scripts.length === 0}
          onChange={(e) => setBatchScriptId(e.target.value)}
        >
          {scripts.length === 0 && <option value="">暂无脚本</option>}
          {scripts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <span className="text-mute">轮数</span>
        <NumberInput
          className="h-7 w-16 text-xs"
          min={1}
          max={99999}
          disabled={anyRunning}
          value={batchRepeat}
          onChange={(v) => setBatchRepeat(Math.max(1, Math.round(v)))}
        />
        <span className="text-mute">应用</span>
        <Select
          className="h-7 w-44 text-xs"
          value={batchOwner}
          disabled={anyRunning}
          onChange={(e) => setBatchOwner(e.target.value)}
        >
          <option value="__all__">全部应用 ({sortedWindows.length})</option>
          {owners.map(([owner, count]) => (
            <option key={owner} value={owner}>
              {owner} ({count})
            </option>
          ))}
        </Select>
        <Button
          variant="default"
          small
          disabled={anyRunning || scripts.length === 0 || sortedWindows.length === 0}
          onClick={applyBatch}
        >
          <CheckSquare size={13} /> 一键应用
        </Button>
        <Button variant="ghost" small disabled={anyRunning} className="text-mute" onClick={clearSelection}>
          清空勾选
        </Button>
      </div>

      {/* Main pairing & live status table */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          <table className="w-full text-xs">
            <thead className="border-b border-line bg-canvas/50 text-left text-mute">
              <tr>
                <th className="w-10 px-3 py-2.5" />
                <th className="py-2.5 pr-3 font-medium">目标窗口</th>
                <th className="w-64 py-2.5 pr-3 font-medium">运行脚本</th>
                <th className="w-24 py-2.5 pr-3 font-medium">轮数</th>
                <th className="w-40 py-2.5 pr-3 font-medium">当前状态</th>
                <th className="w-24 px-3 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const draft = draftFor(row.key);
                const run = latestRunForSurface(runs, order, row.key);
                const running = !!run && isRunActive(run);
                const isFocusedRow =
                  selectedSurfaceKey === row.key || (!selectedSurfaceKey && activeLogRun?.surfaceKey === row.key);
                const badge = run ? phaseBadge(run) : null;

                return (
                  <tr
                    key={row.key}
                    onClick={() => setSelectedSurfaceKey(row.key)}
                    className={cn(
                      'cursor-pointer border-b border-line/50 last:border-b-0 transition-colors',
                      isFocusedRow ? 'bg-accent/10' : 'hover:bg-raised/40',
                    )}
                  >
                    <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-accent"
                        disabled={anyRunning || scripts.length === 0}
                        checked={running ? true : draft.selected}
                        onChange={(e) => setDraft(row.key, { selected: e.target.checked }, draft)}
                      />
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center gap-1.5 font-medium text-ink" title={row.label}>
                        {row.isFullScreen && <Monitor size={13} className="shrink-0 text-mute" />}
                        <span className="max-w-md truncate">{row.title}</span>
                      </div>
                      <div className="text-[11px] text-mute">{row.subtitle}</div>
                    </td>
                    <td className="py-2.5 pr-3" onClick={(e) => e.stopPropagation()}>
                      {anyRunning ? (
                        <span className="text-ink">
                          {run?.scriptName ?? scripts.find((s) => s.id === draft.scriptId)?.name ?? '—'}
                        </span>
                      ) : (
                        <div className="flex items-center gap-1">
                          <Select
                            className="h-7 flex-1 text-xs"
                            value={draft.scriptId}
                            disabled={scripts.length === 0}
                            onChange={(e) => setDraft(row.key, { scriptId: e.target.value, selected: true }, draft)}
                          >
                            {scripts.length === 0 && <option value="">暂无脚本</option>}
                            {scripts.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </Select>
                          {draft.scriptId && (
                            <button
                              type="button"
                              className="rounded p-1 text-mute hover:bg-raised hover:text-ink"
                              title="切换到「编辑」模式打开此脚本"
                              onClick={() => void editScript(draft.scriptId)}
                            >
                              <Pencil size={12} />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3" onClick={(e) => e.stopPropagation()}>
                      {anyRunning ? (
                        <span className="font-mono text-mute">
                          {run ? `${run.currentRound}/${run.repeat}` : draft.selected ? `${draft.repeat}` : '—'}
                        </span>
                      ) : (
                        <NumberInput
                          className="h-7 w-16 text-xs"
                          min={1}
                          max={99999}
                          value={draft.repeat}
                          onChange={(v) => setDraft(row.key, { repeat: Math.max(1, Math.round(v)) }, draft)}
                        />
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      {badge ? (
                        <div className="inline-flex items-center gap-1.5">
                          <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium', badge.tone)}>
                            {badge.text}
                          </span>
                          {run && run.repeat > 1 && running && (
                            <span className="font-mono text-[11px] text-mute">
                              {run.currentRound}/{run.repeat}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-mute">{draft.selected ? '待启动' : '空闲'}</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      {running && run ? (
                        <Button
                          variant="danger"
                          small
                          disabled={run.status === 'stopping'}
                          onClick={() => void stopRun(run.id)}
                        >
                          <Square size={10} /> 停止
                        </Button>
                      ) : (
                        <span className="text-mute">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom dedicated live log pane */}
      {logOpen ? (
        <div className="flex h-56 shrink-0 flex-col border-t border-line bg-panel">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-xs">
            <span className="font-medium text-ink">实时日志</span>
            {activeLogRun ? (
              <span className="truncate text-mute">
                — {activeLogRun.surfaceLabel} · {activeLogRun.scriptName}
              </span>
            ) : selectedRowMeta ? (
              <span className="truncate text-mute">— {selectedRowMeta.label}（暂无运行记录）</span>
            ) : (
              <span className="text-mute">— 点击上方窗口行查看独立日志</span>
            )}
            <div className="ml-auto flex items-center gap-2">
              {activeLogRun && (
                <>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs text-mute hover:text-ink"
                    onClick={() => void copyActiveLogs()}
                  >
                    <Copy size={12} /> 复制
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs text-mute hover:text-danger"
                    onClick={() => clearLogs(activeLogRun.id)}
                  >
                    <Trash2 size={12} /> 清空
                  </button>
                </>
              )}
              <button type="button" className="text-xs text-mute hover:text-ink" onClick={() => setLogOpen(false)}>
                收起
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1">
            {activeLogRun ? (
              <LogStream
                logs={activeLogRun.logs}
                result={activeLogRun.lastResult}
                onClear={() => clearLogs(activeLogRun.id)}
                emptyText="等待该窗口输出日志…"
              />
            ) : (
              <Empty>启动任务后，点击任意窗口行在此查看独立实时日志</Empty>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="h-7 shrink-0 border-t border-line bg-panel text-xs text-mute hover:text-ink"
          onClick={() => setLogOpen(true)}
        >
          展开实时日志
        </button>
      )}
    </div>
  );
}
