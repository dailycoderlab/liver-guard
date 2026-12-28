import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type NodeProps, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { memo, useEffect, useMemo } from 'react';
import { NODE_SPECS, outputHandles, summarize } from '@/ir/catalog';
import { toFlowState, type LiverGuardNode } from '@/ir/graph';
import type { IrDoc } from '@/ir/model';
import { HEADER_IN_TOP } from '@/ir/nodeBox';

function ReadOnlyNodeView({ data }: NodeProps<LiverGuardNode>) {
  const spec = NODE_SPECS[data.kind];
  const handles = outputHandles(data.kind, data.params);
  const Icon = spec.icon;
  const summary = summarize(data.kind, data.params);

  return (
    <div className="w-[210px] rounded-lg border border-line bg-panel text-ink shadow-md">
      <div className="relative flex h-8 items-center gap-1.5 rounded-t-[7px] px-2.5 text-ink">
        {data.kind !== 'start' && handles.length === 0 && (
          <Handle type="target" position={Position.Left} style={{ top: HEADER_IN_TOP }} className="liverguard-handle-in" />
        )}
        <Icon size={14} />
        <span className="truncate font-medium">{data.label || spec.label}</span>
        {data.label && <span className="ml-auto text-[11px] opacity-70">{spec.label}</span>}
      </div>
      {summary && (
        <div className="flex h-9 items-center px-2.5">
          <span className="min-w-0 flex-1 truncate text-xs text-mute">{summary}</span>
        </div>
      )}
      {handles.map((h, i) => (
        <div key={h.id} className="relative flex h-6 items-center justify-end border-t border-line/60 pr-4 pl-2.5 text-[11px]">
          {i === 0 && data.kind !== 'start' && <Handle type="target" position={Position.Left} className="liverguard-handle-in" />}
          <span className={h.tone === 'fail' ? 'text-danger' : 'text-ok'}>{h.label}</span>
          <Handle type="source" position={Position.Right} id={h.id} className={h.tone === 'fail' ? 'liverguard-handle-fail' : 'liverguard-handle-ok'} />
        </div>
      ))}
    </div>
  );
}

const nodeTypes: NodeTypes = { liverguard: memo(ReadOnlyNodeView) };

function ReadOnlyCanvasInner({ ir, viewKey }: { ir: IrDoc; viewKey: string }) {
  const { nodes, edges } = useMemo(() => toFlowState(ir.flow), [ir]);
  const flow = useReactFlow();

  useEffect(() => {
    const raf = requestAnimationFrame(() => flow.fitView({ padding: 0.25, maxZoom: 1, duration: 0 }));
    return () => cancelAnimationFrame(raf);
  }, [viewKey, flow]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      minZoom={0.2}
      maxZoom={1.5}
      defaultEdgeOptions={{ type: 'smoothstep', style: { strokeWidth: 1.75 } }}
      proOptions={{ hideAttribution: true }}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.1} color="var(--canvas-dot)" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

export function ReadOnlyCanvas({ ir, viewKey }: { ir: IrDoc; viewKey: string }) {
  return (
    <div className="h-full w-full">
      <ReactFlowProvider>
        <ReadOnlyCanvasInner ir={ir} viewKey={viewKey} />
      </ReactFlowProvider>
    </div>
  );
}
