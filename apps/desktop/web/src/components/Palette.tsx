import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CATEGORY_LABELS, NODE_ORDER, NODE_SPECS, type Category } from '@/ir/catalog';
import type { NodeType } from '@/ir/model';
import { dropPaletteNode } from '@/lib/paletteDrag';
import { useEditor } from '@/store/editor';
import { activeRunsCount, useRuns } from '@/store/runs';

const CATEGORIES: Category[] = ['flow', 'action', 'wait', 'logic'];
const DRAG_THRESHOLD = 5;

interface DragState {
  kind: NodeType;
  x: number;
  y: number;
}

/** Drag onto the canvas, or click to add after the selected node. */
export function Palette() {
  const addNode = useEditor((s) => s.addNode);
  const locked = useRuns((s) => activeRunsCount(s.runs) > 0);
  const [dragging, setDragging] = useState<DragState | null>(null);
  const suppressClick = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  useEffect(() => {
    if (locked) {
      cleanupRef.current?.();
      setDragging(null);
    }
  }, [locked]);

  const startPointerDrag = (type: NodeType, event: React.PointerEvent<HTMLButtonElement>) => {
    if (locked || event.button !== 0) return;
    cleanupRef.current?.();
    suppressClick.current = false;

    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let prevCursor = '';

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      if (active) document.body.style.cursor = prevCursor;
      cleanupRef.current = null;
      setDragging(null);
    };

    const onMove = (e: PointerEvent) => {
      if (!active) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
        active = true;
        suppressClick.current = true;
        prevCursor = document.body.style.cursor;
        document.body.style.cursor = 'grabbing';
      }
      setDragging({ kind: type, x: e.clientX, y: e.clientY });
    };

    const onUp = (e: PointerEvent) => {
      const wasDragging = active;
      finish();
      if (wasDragging) {
        dropPaletteNode(type, e.clientX, e.clientY);
        // Clear suppress flag after the browser finishes any queued click event.
        requestAnimationFrame(() => {
          suppressClick.current = false;
        });
      }
    };

    const onCancel = () => {
      finish();
      suppressClick.current = false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    cleanupRef.current = finish;
  };

  const ghostSpec = dragging ? NODE_SPECS[dragging.kind] : null;
  const GhostIcon = ghostSpec?.icon;

  return (
    <>
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 overflow-y-auto border-0 p-3 disabled:opacity-50">
        {CATEGORIES.map((category) => (
          <div key={category}>
            <div className="mb-1.5 text-xs font-medium text-mute">{CATEGORY_LABELS[category]}</div>
            <div className="grid grid-cols-2 gap-1.5">
              {NODE_ORDER.filter((t) => t !== 'start' && NODE_SPECS[t].category === category).map((type) => {
                const spec = NODE_SPECS[type];
                const Icon = spec.icon;
                return (
                  <button
                    key={type}
                    type="button"
                    title={spec.hint}
                    onPointerDown={(e) => startPointerDrag(type, e)}
                    onClick={() => {
                      if (suppressClick.current) {
                        suppressClick.current = false;
                        return;
                      }
                      addNode(type);
                    }}
                    className="flex cursor-grab items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1.5 text-left hover:border-accent active:cursor-grabbing"
                  >
                    <span className={`flex h-5 w-5 items-center justify-center rounded text-white ${spec.accent}`}>
                      <Icon size={12} />
                    </span>
                    <span className="truncate text-xs">{spec.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </fieldset>
      {dragging &&
        ghostSpec &&
        GhostIcon &&
        createPortal(
          <div
            style={{ left: dragging.x, top: dragging.y }}
            className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md border border-accent bg-panel px-2.5 py-1.5 text-ink shadow-xl opacity-95"
          >
            <span className={`flex h-5 w-5 items-center justify-center rounded text-white ${ghostSpec.accent}`}>
              <GhostIcon size={12} />
            </span>
            <span className="text-xs font-medium">{ghostSpec.label}</span>
          </div>,
          document.body,
        )}
    </>
  );
}
