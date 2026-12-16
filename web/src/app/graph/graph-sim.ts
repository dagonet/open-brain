/**
 * Pure (React-free) parts of the knowledge-graph force simulation: node
 * seeding, graph builders and one physics step. Everything here is
 * deterministic so the graph can be built during render, on the server and in
 * the browser alike.
 */

export const DEFAULT_WIDTH = 900;
export const DEFAULT_HEIGHT = 650;
export const DEFAULT_RADIUS = 12;

/** Half-open spread of the seed positions around the centre: +/- 100. */
const SEED_SPREAD = 200;

/** Fields every simulated node carries. `r` is the drawn radius. */
export interface SimNodeBase {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

/** Fields every simulated edge carries. */
export interface SimEdgeBase {
  source: string;
  target: string;
}

export interface Graph<N extends SimNodeBase, E extends SimEdgeBase> {
  nodes: N[];
  edges: E[];
}

// ---------- seeding ----------

/** lowbias32 integer hash: a bijection on uint32, integer ops only. */
function mix32(input: number): number {
  let x = input >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * Deterministic start position for the node at `index`: centre +/- 100 in
 * both axes. x and y come from distinct inputs of a bijective hash, so no two
 * indices share an x (and therefore no two nodes coincide, which would zero
 * the repulsion). Only integer operations and exact division by 2^32 are used,
 * so server and browser produce identical values.
 */
export function seedPosition(
  index: number,
  width: number = DEFAULT_WIDTH,
  height: number = DEFAULT_HEIGHT,
): { x: number; y: number } {
  const fx = mix32(2 * index + 1) / 4294967296;
  const fy = mix32(2 * index + 2) / 4294967296;
  return {
    x: width / 2 + (fx - 0.5) * SEED_SPREAD,
    y: height / 2 + (fy - 0.5) * SEED_SPREAD,
  };
}

// ---------- thought (contradiction) graph ----------

export interface ThoughtNode {
  id: string;
  raw_text: string;
  thought_type: string;
  topics: string[];
  created_at: string;
}

export interface ContradictionEdge {
  id: string;
  thought_a_id: string;
  thought_b_id: string;
  reason: string;
  severity: number;
  confidence: number;
  status: string;
  detected_at: string;
}

export interface ThoughtSimNode extends SimNodeBase {
  thought: ThoughtNode;
  degree: number;
}

export interface ThoughtSimEdge extends SimEdgeBase {
  contradiction: ContradictionEdge;
}

/**
 * Builds the contradiction graph. Degree counts every contradiction, also one
 * whose other thought is missing from `thoughtMap`; nodes without a thought
 * and edges with a missing endpoint are dropped.
 */
export function buildThoughtGraph(
  contradictions: ContradictionEdge[],
  thoughtMap: Map<string, ThoughtNode>,
): Graph<ThoughtSimNode, ThoughtSimEdge> {
  const nodeIds = new Set<string>();
  const degree = new Map<string, number>();
  for (const c of contradictions) {
    nodeIds.add(c.thought_a_id);
    nodeIds.add(c.thought_b_id);
    degree.set(c.thought_a_id, (degree.get(c.thought_a_id) ?? 0) + 1);
    degree.set(c.thought_b_id, (degree.get(c.thought_b_id) ?? 0) + 1);
  }

  const nodes: ThoughtSimNode[] = [];
  for (const id of nodeIds) {
    const thought = thoughtMap.get(id);
    if (!thought) continue;
    const deg = degree.get(id) ?? 0;
    nodes.push({
      id,
      ...seedPosition(nodes.length),
      vx: 0,
      vy: 0,
      r: DEFAULT_RADIUS + deg * 2,
      thought,
      degree: deg,
    });
  }

  const present = new Set(nodes.map((n) => n.id));
  const edges: ThoughtSimEdge[] = [];
  for (const c of contradictions) {
    if (!present.has(c.thought_a_id) || !present.has(c.thought_b_id)) continue;
    edges.push({ source: c.thought_a_id, target: c.thought_b_id, contradiction: c });
  }
  return { nodes, edges };
}

// ---------- entity graph ----------

export interface EntityNode {
  entity_key: string;
  display_name: string;
  entity_type: string;
  mention_count: number;
  thought_count: number;
  thought_ids: string[];
  last_mentioned_at: string;
}

export interface EntityEdge {
  source_key: string;
  target_key: string;
  weight: number;
  shared_thought_ids: string[];
}

export interface EntitySimNode extends SimNodeBase {
  entity: EntityNode;
  degree: number;
}

export interface EntitySimEdge extends SimEdgeBase {
  edge_data: EntityEdge;
}

export function entityRadius(entity: EntityNode): number {
  return Math.max(DEFAULT_RADIUS, Math.min(36, Math.sqrt(entity.mention_count) * 3));
}

/** Builds the entity graph; edges whose endpoints are not both entities are dropped. */
export function buildEntityGraph(
  entities: EntityNode[],
  edges: EntityEdge[],
): Graph<EntitySimNode, EntitySimEdge> {
  const idSet = new Set(entities.map((e) => e.entity_key));
  const kept = edges.filter((e) => idSet.has(e.source_key) && idSet.has(e.target_key));
  const degree = new Map<string, number>();
  for (const e of kept) {
    degree.set(e.source_key, (degree.get(e.source_key) ?? 0) + 1);
    degree.set(e.target_key, (degree.get(e.target_key) ?? 0) + 1);
  }
  const nodes: EntitySimNode[] = entities.map((e, i) => ({
    id: e.entity_key,
    ...seedPosition(i),
    vx: 0,
    vy: 0,
    r: entityRadius(e),
    entity: e,
    degree: degree.get(e.entity_key) ?? 0,
  }));
  const simEdges: EntitySimEdge[] = kept.map((e) => ({
    source: e.source_key,
    target: e.target_key,
    edge_data: e,
  }));
  return { nodes, edges: simEdges };
}

// ---------- physics ----------

/**
 * One physics step, mutating `nodes` in place: Coulomb repulsion between all
 * pairs, Hooke spring along edges, centre gravity, then damping and clamping
 * to the bounds. Edges with a missing endpoint are skipped.
 */
export function stepSimulation(
  nodes: SimNodeBase[],
  edges: SimEdgeBase[],
  width: number = DEFAULT_WIDTH,
  height: number = DEFAULT_HEIGHT,
): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = 800 / (dist * dist);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx -= fx;
      a.vy -= fy;
      b.vx += fx;
      b.vy += fy;
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const edge of edges) {
    const a = byId.get(edge.source);
    const b = byId.get(edge.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const force = (dist - 120) * 0.01;
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  for (const node of nodes) {
    node.vx += (width / 2 - node.x) * 0.001;
    node.vy += (height / 2 - node.y) * 0.001;
  }

  for (const node of nodes) {
    node.vx *= 0.85;
    node.vy *= 0.85;
    node.x += node.vx;
    node.y += node.vy;
    node.x = Math.max(DEFAULT_RADIUS, Math.min(width - DEFAULT_RADIUS, node.x));
    node.y = Math.max(DEFAULT_RADIUS, Math.min(height - DEFAULT_RADIUS, node.y));
  }
}
