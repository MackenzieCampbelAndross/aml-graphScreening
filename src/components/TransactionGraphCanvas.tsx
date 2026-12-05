import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, RotateCcw, Network, Disc } from 'lucide-react';
import type { AmlAlert, GraphEdge, GraphNode } from '../engine/amlEngine';

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

interface TransactionGraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedAlert: AmlAlert | null;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  layoutMode: 'force' | 'radial';
  onChangeLayoutMode: (mode: 'force' | 'radial') => void;
}

function getNodeColor(riskScore: number): string {
  if (riskScore >= 80) return '#ef4444'; // critical red
  if (riskScore >= 60) return '#f59e0b'; // high amber
  if (riskScore >= 35) return '#eab308'; // medium yellow
  if (riskScore > 0) return '#38bdf8'; // low sky
  return '#475569'; // clean slate
}

export const TransactionGraphCanvas: React.FC<TransactionGraphCanvasProps> = ({
  nodes,
  edges,
  selectedAlert,
  selectedNodeId,
  onSelectNode,
  layoutMode,
  onChangeLayoutMode,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const simNodesRef = useRef<SimNode[]>([]);
  const simMapRef = useRef<Map<string, SimNode>>(new Map());
  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dragRef = useRef<{
    type: 'node' | 'pan' | null;
    nodeId: string | null;
    startX: number;
    startY: number;
    camStartX: number;
    camStartY: number;
    moved: boolean;
  }>({
    type: null,
    nodeId: null,
    startX: 0,
    startY: 0,
    camStartX: 0,
    camStartY: 0,
    moved: false,
  });

  const [hoveredNode, setHoveredNode] = useState<{
    node: GraphNode;
    screenX: number;
    screenY: number;
  } | null>(null);
  const [size, setSize] = useState({ width: 800, height: 520 });

  // Observe container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Initialize / update simulation nodes when graph data or layout mode changes
  useEffect(() => {
    const prevMap = simMapRef.current;
    const count = Math.max(1, nodes.length);
    const maxVol = Math.max(1, ...nodes.map((n) => n.totalIn + n.totalOut));

    const centerId =
      selectedNodeId && nodes.some((n) => n.id === selectedNodeId)
        ? selectedNodeId
        : nodes[0]?.id ?? null;

    // Precompute BFS distance from centerId for radial layout
    const distMap = new Map<string, number>();
    if (layoutMode === 'radial' && centerId) {
      const adj = new Map<string, string[]>();
      for (const e of edges) {
        if (!adj.has(e.source)) adj.set(e.source, []);
        if (!adj.has(e.target)) adj.set(e.target, []);
        adj.get(e.source)!.push(e.target);
        adj.get(e.target)!.push(e.source);
      }
      const queue: string[] = [centerId];
      distMap.set(centerId, 0);
      while (queue.length > 0) {
        const curr = queue.shift()!;
        const d = distMap.get(curr)!;
        for (const nxt of adj.get(curr) ?? []) {
          if (!distMap.has(nxt)) {
            distMap.set(nxt, d + 1);
            queue.push(nxt);
          }
        }
      }
    }

    const ringGroups = new Map<number, string[]>();
    if (layoutMode === 'radial') {
      for (const n of nodes) {
        const d = distMap.get(n.id) ?? 3;
        const clamped = Math.min(3, d);
        if (!ringGroups.has(clamped)) ringGroups.set(clamped, []);
        ringGroups.get(clamped)!.push(n.id);
      }
    }

    const nextNodes: SimNode[] = nodes.map((n, idx) => {
      const existing = prevMap.get(n.id);
      const volRatio = (n.totalIn + n.totalOut) / maxVol;
      const radius = 9 + Math.sqrt(volRatio) * 14;

      let x = existing?.x ?? 0;
      let y = existing?.y ?? 0;

      if (layoutMode === 'radial') {
        const d = Math.min(3, distMap.get(n.id) ?? 3);
        if (d === 0) {
          x = 0;
          y = 0;
        } else {
          const group = ringGroups.get(d) ?? [n.id];
          const gIdx = group.indexOf(n.id);
          const angle = (gIdx / Math.max(1, group.length)) * Math.PI * 2 - Math.PI / 2;
          const rDist = d === 1 ? 135 : d === 2 ? 235 : 320;
          x = Math.cos(angle) * rDist;
          y = Math.sin(angle) * rDist;
        }
      } else if (!existing) {
        const angle = (idx / count) * Math.PI * 2;
        const spread = 140 + (idx % 3) * 55;
        x = Math.cos(angle) * spread;
        y = Math.sin(angle) * spread;
      }

      return {
        ...n,
        x,
        y,
        vx: existing?.vx ?? 0,
        vy: existing?.vy ?? 0,
        radius,
      };
    });

    simNodesRef.current = nextNodes;
    simMapRef.current = new Map(nextNodes.map((n) => [n.id, n]));
  }, [nodes, edges, layoutMode, selectedNodeId]);

  // Main animation + physics + render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let tick = 0;

    const render = () => {
      tick += 1;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.floor(size.width * dpr);
      const targetH = Math.floor(size.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const simNodes = simNodesRef.current;
      const simMap = simMapRef.current;

      // Force-directed physics step (only in force mode)
      if (layoutMode === 'force' && simNodes.length > 0) {
        const repulsion = 3600;
        const springLen = 135;
        const springK = 0.022;
        const gravity = 0.018;
        const damping = 0.84;

        for (let i = 0; i < simNodes.length; i++) {
          const a = simNodes[i];
          if (dragRef.current.type === 'node' && dragRef.current.nodeId === a.id) continue;

          let fx = -a.x * gravity;
          let fy = -a.y * gravity;

          for (let j = 0; j < simNodes.length; j++) {
            if (i === j) continue;
            const b = simNodes[j];
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const distSq = dx * dx + dy * dy + 0.01;
            const dist = Math.sqrt(distSq);
            const force = repulsion / distSq;
            fx += (dx / dist) * force;
            fy += (dy / dist) * force;
          }

          a.vx = (a.vx + fx) * damping;
          a.vy = (a.vy + fy) * damping;
        }

        // Edge springs
        for (const e of edges) {
          const s = simMap.get(e.source);
          const t = simMap.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const delta = (dist - springLen) * springK;
          const ux = (dx / dist) * delta;
          const uy = (dy / dist) * delta;

          if (!(dragRef.current.type === 'node' && dragRef.current.nodeId === s.id)) {
            s.vx += ux;
            s.vy += uy;
          }
          if (!(dragRef.current.type === 'node' && dragRef.current.nodeId === t.id)) {
            t.vx -= ux;
            t.vy -= uy;
          }
        }

        for (const n of simNodes) {
          if (dragRef.current.type === 'node' && dragRef.current.nodeId === n.id) continue;
          n.x += Math.max(-10, Math.min(10, n.vx));
          n.y += Math.max(-10, Math.min(10, n.vy));
        }
      }

      // Clear & draw background grid
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#090e1a';
      ctx.fillRect(0, 0, size.width, size.height);

      const cam = cameraRef.current;
      const cx = size.width / 2 + cam.x;
      const cy = size.height / 2 + cam.y;

      // Subtle dot grid
      const gridStep = 28 * cam.zoom;
      if (gridStep >= 10) {
        ctx.fillStyle = '#172033';
        const offsetX = ((cx % gridStep) + gridStep) % gridStep;
        const offsetY = ((cy % gridStep) + gridStep) % gridStep;
        for (let gx = offsetX; gx < size.width; gx += gridStep) {
          for (let gy = offsetY; gy < size.height; gy += gridStep) {
            ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5);
          }
        }
      }

      ctx.translate(cx, cy);
      ctx.scale(cam.zoom, cam.zoom);

      // Radial concentric guides
      if (layoutMode === 'radial') {
        ctx.save();
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 1;
        for (const r of [135, 235, 320]) {
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      const alertAccounts = selectedAlert ? new Set(selectedAlert.accounts) : null;
      const alertEdges = selectedAlert ? new Set(selectedAlert.edgeKeys) : null;

      // Draw edges
      for (const e of edges) {
        const s = simMap.get(e.source);
        const t = simMap.get(e.target);
        if (!s || !t) continue;

        const isAlertEdge = alertEdges ? alertEdges.has(e.key) : true;
        const isCycle = e.isCycleEdge;
        const isFlagged = e.flaggedTypologies.length > 0;

        // Check if reverse edge exists so we curve slightly
        const hasReverse = edges.some((other) => other.source === e.target && other.target === e.source);

        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const nx = -dy / dist;
        const ny = dx / dist;
        const curveOffset = hasReverse ? 18 : 0;

        const midX = (s.x + t.x) / 2 + nx * curveOffset;
        const midY = (s.y + t.y) / 2 + ny * curveOffset;

        ctx.save();
        ctx.globalAlpha = alertEdges ? (isAlertEdge ? 0.95 : 0.12) : isFlagged ? 0.85 : 0.35;

        if (isCycle) {
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([7, 4]);
          ctx.lineDashOffset = -(tick * 0.45);
        } else if (e.flaggedTypologies.includes('STRUCTURING')) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2.0;
        } else if (e.flaggedTypologies.includes('MULE_HUB')) {
          ctx.strokeStyle = '#a855f7';
          ctx.lineWidth = 1.9;
        } else if (e.flaggedTypologies.includes('VELOCITY')) {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.8;
        } else {
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 1.1;
        }

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        if (curveOffset !== 0) {
          ctx.quadraticCurveTo(midX, midY, t.x, t.y);
        } else {
          ctx.lineTo(t.x, t.y);
        }
        ctx.stroke();

        // Arrowhead near target node boundary
        const endAngle =
          curveOffset !== 0
            ? Math.atan2(t.y - midY, t.x - midX)
            : Math.atan2(dy, dx);
        const arrowTipX = t.x - Math.cos(endAngle) * (t.radius + 3);
        const arrowTipY = t.y - Math.sin(endAngle) * (t.radius + 3);
        const arrowLen = isFlagged ? 8 : 6;

        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(arrowTipX, arrowTipY);
        ctx.lineTo(
          arrowTipX - Math.cos(endAngle - 0.42) * arrowLen,
          arrowTipY - Math.sin(endAngle - 0.42) * arrowLen
        );
        ctx.lineTo(
          arrowTipX - Math.cos(endAngle + 0.42) * arrowLen,
          arrowTipY - Math.sin(endAngle + 0.42) * arrowLen
        );
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Draw nodes
      for (const n of simNodes) {
        const isAlertAcc = alertAccounts ? alertAccounts.has(n.id) : true;
        const isSelected = selectedNodeId === n.id;

        ctx.save();
        ctx.globalAlpha = alertAccounts ? (isAlertAcc ? 1 : 0.18) : 1;

        const baseColor = getNodeColor(n.riskScore);

        // Mule hub halo
        if (n.isMuleHub) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#a855f7';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Cycle member outer pulse ring
        if (n.isCycleMember) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 4, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        // Selected highlight ring
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 8, 0, Math.PI * 2);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        // Node body
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = baseColor;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0f172a';
        ctx.stroke();

        // Node label
        if (cam.zoom >= 0.65 || n.riskScore >= 35 || isSelected || (alertAccounts && isAlertAcc)) {
          ctx.font = '600 10px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = '#e2e8f0';
          ctx.fillText(n.id, n.x, n.y + n.radius + 5);
        }

        // Risk score badge inside large/flagged nodes
        if (n.riskScore >= 35 && n.radius >= 12) {
          ctx.font = '700 9px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#090d16';
          ctx.fillText(String(n.riskScore), n.x, n.y);
        }

        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [size, edges, selectedAlert, selectedNodeId, layoutMode]);

  // Coordinate helper: screen -> world
  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, sx: 0, sy: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cam = cameraRef.current;
    const wx = (sx - size.width / 2 - cam.x) / cam.zoom;
    const wy = (sy - size.height / 2 - cam.y) / cam.zoom;
    return { x: wx, y: wy, sx, sy };
  };

  const findNodeAt = (wx: number, wy: number): SimNode | null => {
    const list = simNodesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      const dx = wx - n.x;
      const dy = wy - n.y;
      if (dx * dx + dy * dy <= (n.radius + 5) * (n.radius + 5)) {
        return n;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(x, y);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (hit) {
      dragRef.current = {
        type: 'node',
        nodeId: hit.id,
        startX: e.clientX,
        startY: e.clientY,
        camStartX: cameraRef.current.x,
        camStartY: cameraRef.current.y,
        moved: false,
      };
    } else {
      dragRef.current = {
        type: 'pan',
        nodeId: null,
        startX: e.clientX,
        startY: e.clientY,
        camStartX: cameraRef.current.x,
        camStartY: cameraRef.current.y,
        moved: false,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, sx, sy } = screenToWorld(e.clientX, e.clientY);
    const drag = dragRef.current;

    if (drag.type === 'node' && drag.nodeId) {
      if (
        Math.abs(e.clientX - drag.startX) > 3 ||
        Math.abs(e.clientY - drag.startY) > 3
      ) {
        drag.moved = true;
      }
      const n = simMapRef.current.get(drag.nodeId);
      if (n) {
        n.x = x;
        n.y = y;
        n.vx = 0;
        n.vy = 0;
      }
      setHoveredNode(null);
      return;
    }

    if (drag.type === 'pan') {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        drag.moved = true;
      }
      cameraRef.current.x = drag.camStartX + dx;
      cameraRef.current.y = drag.camStartY + dy;
      setHoveredNode(null);
      return;
    }

    const hit = findNodeAt(x, y);
    if (hit) {
      setHoveredNode({ node: hit, screenX: sx, screenY: sy });
    } else {
      setHoveredNode(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag.moved) {
      if (drag.type === 'node' && drag.nodeId) {
        onSelectNode(selectedNodeId === drag.nodeId ? null : drag.nodeId);
      } else if (drag.type === 'pan') {
        onSelectNode(null);
      }
    }
    dragRef.current.type = null;
    dragRef.current.nodeId = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    cameraRef.current.zoom = Math.max(0.35, Math.min(2.8, cameraRef.current.zoom * factor));
  };

  const resetCamera = () => {
    cameraRef.current = { x: 0, y: 0, zoom: 1 };
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-[460px] bg-[#090e1a] rounded-xl border border-slate-800 overflow-hidden select-none"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setHoveredNode(null)}
        onWheel={handleWheel}
        className="w-full h-full block cursor-grab active:cursor-grabbing"
      />

      {/* Top-left controls */}
      <div className="absolute top-3 left-3 flex items-center gap-1.5 bg-slate-900/90 backdrop-blur border border-slate-700/80 rounded-lg p-1">
        <button
          type="button"
          onClick={() => onChangeLayoutMode('force')}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
            layoutMode === 'force'
              ? 'bg-blue-600 text-white'
              : 'text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Network className="w-3.5 h-3.5" aria-hidden="true" />
          Force Graph
        </button>
        <button
          type="button"
          onClick={() => onChangeLayoutMode('radial')}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
            layoutMode === 'radial'
              ? 'bg-blue-600 text-white'
              : 'text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Disc className="w-3.5 h-3.5" aria-hidden="true" />
          Radial Hub
        </button>
        <div className="w-px h-4 bg-slate-700 mx-0.5" />
        <button
          type="button"
          onClick={resetCamera}
          title="Reset zoom & pan"
          className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            cameraRef.current.zoom = Math.min(2.4, cameraRef.current.zoom * 1.2);
          }}
          title="Zoom in"
          className="p-1.5 rounded-md text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
        >
          <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Bottom-left Legend */}
      <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 bg-slate-900/90 backdrop-blur border border-slate-700/80 rounded-lg px-3 py-2 text-[11px] text-slate-300">
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block" />
          Cycle / Critical (80+)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" />
          Structuring / High (60–79)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full border-2 border-purple-500 inline-block" />
          Mule Hub
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-slate-600 inline-block" />
          Clean Entity
        </span>
      </div>

      {/* Hover Tooltip */}
      {hoveredNode && (
        <div
          className="pointer-events-none absolute z-20 bg-slate-950/95 border border-slate-700 rounded-lg px-3 py-2 shadow-xl text-xs max-w-[240px]"
          style={{
            left: Math.min(size.width - 250, Math.max(12, hoveredNode.screenX + 14)),
            top: Math.min(size.height - 110, Math.max(12, hoveredNode.screenY + 14)),
          }}
        >
          <div className="flex items-center justify-between gap-3 font-semibold text-slate-100">
            <span className="truncate">{hoveredNode.node.id}</span>
            <span className="tabular-nums px-1.5 py-0.5 rounded bg-slate-800 text-[10px]">
              Risk {hoveredNode.node.riskScore}
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-slate-400 tabular-nums">
            <span>Inflow: ${Math.round(hoveredNode.node.totalIn).toLocaleString()}</span>
            <span>Outflow: ${Math.round(hoveredNode.node.totalOut).toLocaleString()}</span>
            <span>In Degree: {hoveredNode.node.inDegree}</span>
            <span>Out Degree: {hoveredNode.node.outDegree}</span>
          </div>
          {hoveredNode.node.typologies.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {hoveredNode.node.typologies.map((t) => (
                <span
                  key={t}
                  className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 text-[10px] font-medium"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
