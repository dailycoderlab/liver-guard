import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useEffect, useRef } from 'react';
import { NODE_SPECS } from '@/ir/catalog';
import { pointInRect, registerCanvasDrop } from '@/lib/paletteDrag';
import { useEditor } from '@/store/editor';
import { LiverGuardNodeComponent } from './LiverGuardNode';

const nodeTypes: NodeTypes = { liverguard: LiverGuardNodeComponent };

function CanvasInner() {
  const nodes = useEditor((s) => s.flow.nodes);
  const edges = useEditor((s) => s.flow.edges);
  // The graph is read-only while a run is in progress: node ids in the run overlay must keep meaning.
  const locked = useEditor((s) => s.runStatus !== 'idle');
  const { onNodesChange, onEdgesChange, onConnect, beginDrag, addNode } = useEditor.getState();
  const flow = useReactFlow();
  const fitted = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Fit the view the first time each script is shown.
  const scriptId = useEditor((s) => s.scriptId);
  useEffect(() => {
    if (fitted.current === scriptId) return;
    fitted.current = scriptId;
    requestAnimationFrame(() => flow.fitView({ padding: 0.3, maxZoom: 1, duration: 0 }));
  }, [scriptId, flow]);

  // After 整理 the graph may have moved out of view.
  const layoutTick = useEditor((s) => s.layoutTick);
  useEffect(() => {
    if (layoutTick === 0) return;
    requestAnimationFrame(() => flow.fitView({ padding: 0.3, maxZoom: 1, duration: 200 }));
  }, [layoutTick, flow]);

  useEffect(() => {
    return registerCanvasDrop((kind, clientX, clientY) => {
      if (useEditor.getState().runStatus !== 'idle') return false;
      if (!NODE_SPECS[kind]) return false;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || !pointInRect(clientX, clientY, rect)) return false;
      const position = flow.screenToFlowPosition({ x: clientX - 110, y: clientY - 20 });
      addNode(kind, { position, after: null });
      return true;
    });
  }, [addNode, flow]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeDragStart={beginDrag}
        nodesDraggable={!locked}
        nodesConnectable={!locked}
        deleteKeyCode={locked ? null : ['Backspace', 'Delete']}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={['Meta', 'Control']}
        minZoom={0.25}
        maxZoom={1.75}
        snapToGrid
        snapGrid={[10, 10]}
        defaultEdgeOptions={{ type: 'smoothstep', style: { strokeWidth: 1.75 } }}
        connectionRadius={28}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--canvas-dot)" />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable nodeColor="var(--minimap-node)" maskColor="var(--minimap-mask)" className="!bg-panel !border !border-line" />
      </ReactFlow>
    </div>
  );
}

export function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}
