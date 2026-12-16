'use client';

import { useEffect, useRef, useCallback } from 'react';
import {
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  stepSimulation,
  type Graph,
  type SimEdgeBase,
  type SimNodeBase,
} from './graph-sim';

/**
 * Writes the current node positions straight to the SVG (no React render).
 * Elements are matched by class and data-id / data-source / data-target.
 */
function paint(svg: SVGSVGElement, byId: Map<string, SimNodeBase>) {
  svg.querySelectorAll<SVGCircleElement>('circle.node').forEach((el) => {
    const n = byId.get(el.getAttribute('data-id') ?? '');
    if (n) {
      el.setAttribute('cx', String(n.x));
      el.setAttribute('cy', String(n.y));
    }
  });

  svg.querySelectorAll<SVGTextElement>('text.label').forEach((el) => {
    const n = byId.get(el.getAttribute('data-id') ?? '');
    if (n) {
      el.setAttribute('x', String(n.x));
      el.setAttribute('y', String(n.y + n.r + 14));
    }
  });

  svg.querySelectorAll<SVGLineElement>('line.edge').forEach((el) => {
    const a = byId.get(el.getAttribute('data-source') ?? '');
    const b = byId.get(el.getAttribute('data-target') ?? '');
    if (a && b) {
      el.setAttribute('x1', String(a.x));
      el.setAttribute('y1', String(a.y));
      el.setAttribute('x2', String(b.x));
      el.setAttribute('y2', String(b.y));
    }
  });
}

/**
 * Runs a prebuilt (immutable) graph through the force simulation.
 *
 * The graph is built purely during render by the caller (useMemo). This hook
 * clones its nodes into a ref, steps the physics in one rAF loop and writes
 * the positions to the DOM; React is not re-rendered per frame. A new graph
 * restarts the simulation and cancels the previous loop.
 */
export function useSimulation<N extends SimNodeBase, E extends SimEdgeBase>(
  graph: Graph<N, E>,
  width: number = DEFAULT_WIDTH,
  height: number = DEFAULT_HEIGHT,
) {
  const svgRef = useRef<SVGSVGElement>(null);
  const nodesRef = useRef<SimNodeBase[]>([]);
  const dragRef = useRef<{ node: SimNodeBase; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const nodes: SimNodeBase[] = graph.nodes.map((n) => ({ ...n }));
    nodesRef.current = nodes;
    dragRef.current = null;
    if (nodes.length === 0) return;

    const byId = new Map(nodes.map((n) => [n.id, n]));
    let raf = 0;
    const frame = () => {
      stepSimulation(nodes, graph.edges, width, height);
      if (svgRef.current) paint(svgRef.current, byId);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      dragRef.current = null;
      nodesRef.current = [];
    };
  }, [graph, width, height]);

  // ---------- pointer drag handlers ----------

  const handlePointerDown = useCallback((e: React.PointerEvent, nodeId: string) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    const node = nodesRef.current.find((n) => n.id === nodeId);
    const svg = svgRef.current;
    if (!node || !svg) return;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const svgPt = pt.matrixTransform(ctm.inverse());
    dragRef.current = {
      node,
      ox: node.x - svgPt.x,
      oy: node.y - svgPt.y,
    };
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const svg = svgRef.current;
    if (!svg) return;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const svgPt = pt.matrixTransform(ctm.inverse());
    drag.node.x = svgPt.x + drag.ox;
    drag.node.y = svgPt.y + drag.oy;
  }, []);

  const handlePointerUp = useCallback(() => {
    dragRef.current = null;
  }, []);

  return { svgRef, handlePointerDown, handlePointerMove, handlePointerUp };
}
