import * as Dialog from '@radix-ui/react-dialog';
import { Camera, Crosshair, ImageUp, Pause, Play, Scissors, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { backend, type FramePacket, type Rect } from '@/api';
import { clamp, HANDLES, type Handle, normalize, resizeRect } from '@/lib/selection';
import { surfaceLabel, surfaceValue } from '@/lib/surface';
import { guarded, requireSurface, uploadImage } from '@/store/actions';
import { useEditor } from '@/store/editor';
import { useUi } from '@/store/ui';
import { Button, Input } from './ui';

type Mode = 'idle' | 'live' | 'frozen';

/** Put a freshly made target on the selected node when that slot is empty. */
function assignToSelected(name: string) {
  const state = useEditor.getState();
  const node = state.flow.nodes.find((n) => n.selected);
  if (!node) return;
  const { kind, params } = node.data;
  if ((kind === 'tap' || kind === 'longPress' || kind === 'waitGone') && !params.target) state.updateNode(node.id, { params: { ...params, target: name } });
  else if (kind === 'swipe' && !params.from) state.updateNode(node.id, { params: { ...params, from: name } });
  else if (kind === 'waitFor') state.updateNode(node.id, { params: { ...params, any: [...((params.any as string[]) ?? []), name] } });
}

export function LiveCaptureDialog() {
  const open = useUi((s) => s.liveDialogOpen);
  const setUi = useUi((s) => s.set);
  const surface = useEditor((s) => s.surface);
  const scriptId = useEditor((s) => s.scriptId);
  const windows = useUi((s) => s.windows);
  const notify = useUi((s) => s.notify);
  const pendingFrame = useUi((s) => s.pendingFrame);

  const [mode, setMode] = useState<Mode>('idle');
  const modeRef = useRef<Mode>('idle');
  modeRef.current = mode;
  const [frame, setFrame] = useState<{ seq: number; w: number; h: number } | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [candidates, setCandidates] = useState<Rect[]>([]);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [name, setName] = useState('target');
  const [error, setError] = useState<string | null>(null);
  /** Where the frozen frame came from: a capture of the surface, or an uploaded file. */
  const [source, setSource] = useState<'screen' | 'image'>('screen');
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef<null | (() => Promise<void>)>(null);
  const lastFrozenPacketRef = useRef<FramePacket | null>(null);
  const decoding = useRef(false);
  const drag = useRef<{ start: { x: number; y: number }; moved: boolean } | null>(null);
  const lastClick = useRef<{ x: number; y: number } | null>(null);
  const resize = useRef<{ handle: Handle; orig: Rect } | null>(null);

  const draw = useCallback(async (packet: FramePacket) => {
    const canvas = canvasRef.current;
    if (!canvas || decoding.current) return;
    decoding.current = true;
    try {
      const bitmap = await createImageBitmap(packet.image);
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      // Read the size first: `close()` zeroes it, and the state updater runs later.
      const { width, height } = bitmap;
      bitmap.close();
      setFrame((prev) => (prev && prev.w === width && prev.h === height ? { ...prev, seq: packet.seq } : { seq: packet.seq, w: width, h: height }));
    } finally {
      decoding.current = false;
    }
  }, []);

  const stopLive = useCallback(async () => {
    const stop = stopRef.current;
    stopRef.current = null;
    if (stop) await guarded(stop);
  }, []);

  const startLive = useCallback(async () => {
    const target = await requireSurface();
    if (!target) return;
    setError(null);
    setRect(null);
    setCandidates([]);
    lastFrozenPacketRef.current = null;
    const stop = await guarded(() => backend.liveStart(target, (p) => void draw(p), (m) => setError(m)));
    if (stop) {
      stopRef.current = stop;
      setMode('live');
    }
  }, [draw]);

  const freeze = useCallback(async () => {
    const packet = await guarded(() => backend.snapshot());
    await stopLive();
    if (!packet) return;
    lastFrozenPacketRef.current = packet;
    decoding.current = false;
    await draw(packet);
    setSource('screen');
    setMode('frozen');
  }, [draw, stopLive]);

  // Measure the available stage viewport so the canvas always fits cleanly inside the modal.
  useEffect(() => {
    if (!open || !viewportEl) return;
    const update = () => {
      const style = getComputedStyle(viewportEl);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      setViewportSize({
        w: Math.max(0, viewportEl.clientWidth - padX),
        h: Math.max(0, viewportEl.clientHeight - padY),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(viewportEl);
    return () => ro.disconnect();
  }, [open, viewportEl]);

  // Redraw the retained frozen screenshot when reopening the dialog (Dialog.Content remounts the canvas).
  useEffect(() => {
    if (!open || !viewportEl || mode !== 'frozen' || pendingFrame) return;
    const packet = lastFrozenPacketRef.current;
    if (!packet) return;
    decoding.current = false;
    void draw(packet);
  }, [open, viewportEl, mode, pendingFrame, draw]);

  // An uploaded screenshot replaces whatever is showing and is boxed like a frozen capture.
  useEffect(() => {
    if (!open || !viewportEl || !pendingFrame) return;
    useUi.getState().set({ pendingFrame: null });
    void (async () => {
      await stopLive();
      setError(null);
      setRect(null);
      setCandidates([]);
      lastClick.current = null;
      lastFrozenPacketRef.current = pendingFrame;
      decoding.current = false;
      await draw(pendingFrame);
      setSource('image');
      setMode('frozen');
    })();
  }, [open, viewportEl, pendingFrame, draw, stopLive]);

  // The preview only runs while this dialog is open.
  useEffect(() => {
    if (!open && mode === 'live') {
      void stopLive().then(() => setMode('idle'));
    }
  }, [open, mode, stopLive]);
  useEffect(() => () => void stopLive(), [stopLive]);
  // Picking another surface ends a preview of the old one.
  const surfaceKey = surfaceValue(surface);
  useEffect(() => {
    if (modeRef.current === 'live') void stopLive().then(() => setMode('idle'));
  }, [surfaceKey, stopLive]);

  const toImage = (e: React.PointerEvent) => {
    const box = (stageRef.current ?? e.currentTarget).getBoundingClientRect();
    return { x: clamp(((e.clientX - box.left) / box.width) * (frame?.w ?? 1), 0, frame?.w ?? 1), y: clamp(((e.clientY - box.top) / box.height) * (frame?.h ?? 1), 0, frame?.h ?? 1) };
  };

  const onHandleDown = (e: React.PointerEvent, handle: Handle) => {
    if (!rect) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    resize.current = { handle, orig: rect };
    // A hand-tuned box is no longer one of the engine's candidates.
    setCandidates([]);
    lastClick.current = null;
  };
  const onHandleMove = (e: React.PointerEvent) => {
    const r = resize.current;
    if (!r || !frame) return;
    setRect(resizeRect(r.orig, r.handle, toImage(e)));
  };
  const onHandleUp = () => {
    resize.current = null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (mode !== 'frozen') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start: toImage(e), moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !frame) return;
    const here = toImage(e);
    const box = e.currentTarget.getBoundingClientRect();
    const pixels = Math.hypot(((here.x - d.start.x) / frame.w) * box.width, ((here.y - d.start.y) / frame.h) * box.height);
    if (pixels > 4) d.moved = true;
    if (d.moved) setRect(normalize(d.start, here));
  };
  const onPointerUp = async (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || !frame) return;
    if (d.moved) {
      setCandidates([]);
      return;
    }
    // A click asks the core for boxes around that point; clicking again in the same place cycles them.
    const at = toImage(e);
    const prev = lastClick.current;
    lastClick.current = at;
    if (prev && candidates.length > 1 && Math.hypot(prev.x - at.x, prev.y - at.y) < 6) {
      const next = (candidateIndex + 1) % candidates.length;
      setCandidateIndex(next);
      setRect(candidates[next]);
      return;
    }
    const found = await guarded(() => backend.detectCandidates(frame.seq, Math.round(at.x), Math.round(at.y)));
    if (found?.length) {
      setCandidates(found);
      setCandidateIndex(0);
      setRect(found[0]);
    }
  };

  const createTemplate = async () => {
    if (!frame || !rect || rect.w < 4 || rect.h < 4) return notify('框选区域太小', 'error');
    const target = await guarded(() => backend.createTemplate(frame.seq, rect));
    if (!target) return;
    const finalName = useEditor.getState().addTarget(target, name.trim() || 'target');
    assignToSelected(finalName);
    notify(`已创建目标「${finalName}」`);
    setRect(null);
    setCandidates([]);
  };

  const createPoint = () => {
    if (!frame || !rect) return notify('先点击或框选一个位置', 'error');
    const cx = (rect.x + rect.w / 2) / frame.w;
    const cy = (rect.y + rect.h / 2) / frame.h;
    const half = 0.03;
    const zone: [number, number, number, number] = [clamp(cx - half, 0, 1 - 2 * half), clamp(cy - half, 0, 1 - 2 * half), 2 * half, 2 * half];
    const finalName = useEditor.getState().addTarget({ type: 'point', norm: [cx, cy], zone }, name.trim() || 'point');
    assignToSelected(finalName);
    notify(`已创建坐标点「${finalName}」`);
    setRect(null);
  };

  const shown = rect && frame ? { left: `${(rect.x / frame.w) * 100}%`, top: `${(rect.y / frame.h) * 100}%`, width: `${(rect.w / frame.w) * 100}%`, height: `${(rect.h / frame.h) * 100}%` } : null;

  const aspect = frame ? frame.w / frame.h : 16 / 10;
  let stageW = viewportSize.w;
  let stageH = stageW / aspect;
  if (stageH > viewportSize.h) {
    stageH = viewportSize.h;
    stageW = stageH * aspect;
  }
  const stageStyle =
    viewportSize.w > 0 && viewportSize.h > 0
      ? { width: Math.max(1, Math.floor(stageW)), height: Math.max(1, Math.floor(stageH)) }
      : { aspectRatio: `${aspect}`, width: '100%' };

  return (
    <Dialog.Root open={open && Boolean(scriptId)} onOpenChange={(next) => setUi({ liveDialogOpen: next })}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex h-[88vh] w-[90vw] max-w-[1320px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        >
          {/* Header & controls */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
            <Dialog.Title className="mr-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Camera size={15} className="text-accent" />
              <span>画面预览与目标截取</span>
            </Dialog.Title>

            <span className="max-w-72 truncate text-xs text-mute" title="可在顶部工具栏切换运行窗口">
              窗口：<span className={surface ? 'text-ink' : 'text-warn'}>{surface ? surfaceLabel(surface, windows) : '未选择（请先在顶部栏选择）'}</span>
            </span>

            <div className="mx-1 h-5 w-px bg-line" />

            {mode === 'idle' && (
              <Button variant="primary" onClick={startLive}>
                <Play size={14} /> 开始预览
              </Button>
            )}
            {mode === 'live' && (
              <>
                <Button variant="primary" onClick={freeze}>
                  <Camera size={14} /> 截取画面
                </Button>
                <Button onClick={() => void stopLive().then(() => setMode('idle'))}>
                  <Pause size={14} /> 停止
                </Button>
              </>
            )}
            {mode === 'frozen' && (
              <Button onClick={startLive}>
                <Play size={14} /> 继续预览
              </Button>
            )}

            <Button disabled={mode === 'live'} title={mode === 'live' ? '先停止预览' : '用一张截图代替实时画面，在上面框选目标'} onClick={() => void uploadImage()}>
              <ImageUp size={14} /> 上传图片标注
            </Button>

            {error && <span className="truncate text-xs text-danger">{error}</span>}

            <Dialog.Close className="ml-auto rounded p-1 text-mute hover:bg-raised hover:text-ink" title="关闭（Esc）">
              <X size={16} />
            </Dialog.Close>
          </div>

          {/* Large adaptive stage */}
          <div ref={setViewportEl} className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-canvas/80 p-4">
            <div
              ref={stageRef}
              className={`relative overflow-hidden rounded-md border border-line bg-black shadow-lg ${mode === 'frozen' ? 'cursor-crosshair' : ''}`}
              style={stageStyle}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            >
              <canvas ref={canvasRef} className="block h-full w-full" />
              {shown && (
                <div className="pointer-events-none absolute border-2 border-red-500 bg-red-500/15" style={shown}>
                  {mode === 'frozen' &&
                    HANDLES.map((h) => (
                      <div
                        key={h.id}
                        className={`pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-white bg-red-500 ${h.cursor}`}
                        style={{ left: `${h.fx * 100}%`, top: `${h.fy * 100}%`, touchAction: 'none' }}
                        onPointerDown={(e) => onHandleDown(e, h)}
                        onPointerMove={onHandleMove}
                        onPointerUp={onHandleUp}
                        onPointerCancel={onHandleUp}
                      />
                    ))}
                </div>
              )}
              {mode === 'idle' && !frame && (
                <div className="absolute inset-0 flex items-center justify-center text-sm text-mute">
                  选择目标窗口后点击「开始预览」，或点击「上传图片标注」
                </div>
              )}
            </div>
          </div>

          {/* Bottom annotation bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2.5">
            <div className="min-w-0 flex-1 text-xs">
              {mode === 'frozen' && source === 'image' && frame ? (
                <span className="text-warn">
                  已载入图片（{frame.w}×{frame.h}）：请使用完整窗口截图，勿提前裁剪。拖动框选或单击自动识别，可连续创建多个目标。
                </span>
              ) : mode === 'frozen' ? (
                <span className="text-mute">
                  拖动框选目标；单击自动圈出候选框（同位置再点切换）；拖动红框角点可微调范围，支持在同一张截图中连续创建多个目标。
                </span>
              ) : mode === 'live' ? (
                <span className="text-mute">实时画面预览中，点击顶部「截取画面」冻结当前帧开始框选目标。</span>
              ) : (
                <span className="text-mute">创建目标后会自动填入当前选中的节点（若其目标为空），标完关闭窗口即可回到画布。</span>
              )}
            </div>

            {mode === 'frozen' && (
              <div className="flex shrink-0 items-center gap-2">
                <Input className="w-44" value={name} placeholder="目标名称" onChange={(e) => setName(e.target.value)} />
                <Button variant="primary" disabled={!rect} onClick={createTemplate}>
                  <Scissors size={14} /> 创建模板目标
                </Button>
                <Button disabled={!rect} onClick={createPoint} title="不做图像匹配，按屏幕比例点击该位置">
                  <Crosshair size={14} /> 坐标点
                </Button>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
