import type { NodeType } from '@/ir/model';

type DropHandler = (kind: NodeType, clientX: number, clientY: number) => boolean;

let dropHandler: DropHandler | null = null;

/** Register the active canvas drop target; returns an unregister callback. */
export function registerCanvasDrop(handler: DropHandler): () => void {
  dropHandler = handler;
  return () => {
    if (dropHandler === handler) dropHandler = null;
  };
}

/** Attempt to drop a palette node at the given viewport coordinates. */
export function dropPaletteNode(kind: NodeType, clientX: number, clientY: number): boolean {
  return dropHandler ? dropHandler(kind, clientX, clientY) : false;
}

export function pointInRect(x: number, y: number, rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
