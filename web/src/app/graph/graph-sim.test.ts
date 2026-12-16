import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HEIGHT,
  DEFAULT_RADIUS,
  DEFAULT_WIDTH,
  buildEntityGraph,
  buildThoughtGraph,
  seedPosition,
  stepSimulation,
  type ContradictionEdge,
  type EntityEdge,
  type EntityNode,
  type SimNodeBase,
  type ThoughtNode,
} from './graph-sim';

const thought = (id: string): ThoughtNode => ({
  id,
  raw_text: `text ${id}`,
  thought_type: 'note',
  topics: [],
  created_at: '2026-01-01T00:00:00Z',
});

const contradiction = (id: string, a: string, b: string): ContradictionEdge => ({
  id,
  thought_a_id: a,
  thought_b_id: b,
  reason: 'r',
  severity: 3,
  confidence: 0.5,
  status: 'open',
  detected_at: '2026-01-01T00:00:00Z',
});

const entity = (key: string, mentions = 1): EntityNode => ({
  entity_key: key,
  display_name: key,
  entity_type: 'tool',
  mention_count: mentions,
  thought_count: 1,
  thought_ids: [],
  last_mentioned_at: '2026-01-01T00:00:00Z',
});

const entityEdge = (s: string, t: string): EntityEdge => ({
  source_key: s,
  target_key: t,
  weight: 1,
  shared_thought_ids: [],
});

describe('seedPosition', () => {
  it('is deterministic', () => {
    expect(seedPosition(7)).toEqual(seedPosition(7));
    expect(seedPosition(0)).toEqual(seedPosition(0));
  });

  it('stays within centre +/- 100', () => {
    for (let i = 0; i < 500; i++) {
      const p = seedPosition(i);
      expect(Math.abs(p.x - DEFAULT_WIDTH / 2)).toBeLessThanOrEqual(100);
      expect(Math.abs(p.y - DEFAULT_HEIGHT / 2)).toBeLessThanOrEqual(100);
    }
  });

  it('never places two of 200 nodes on the same point', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = seedPosition(i);
      seen.add(`${p.x},${p.y}`);
    }
    expect(seen.size).toBe(200);
  });

  it('spreads over the area (not a degenerate line)', () => {
    const xs = Array.from({ length: 200 }, (_, i) => seedPosition(i).x);
    const ys = Array.from({ length: 200 }, (_, i) => seedPosition(i).y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(150);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(150);
  });
});

describe('buildThoughtGraph', () => {
  it('counts degree, sets radius and keeps edges with both endpoints', () => {
    const map = new Map([thought('a'), thought('b'), thought('c')].map((t) => [t.id, t]));
    const g = buildThoughtGraph([contradiction('1', 'a', 'b'), contradiction('2', 'a', 'c')], map);
    const a = g.nodes.find((n) => n.id === 'a')!;
    expect(a.degree).toBe(2);
    expect(a.r).toBe(DEFAULT_RADIUS + 2 * 2);
    expect(g.nodes.find((n) => n.id === 'b')!.r).toBe(DEFAULT_RADIUS + 2);
    expect(g.edges.map((e) => e.contradiction.id)).toEqual(['1', '2']);
    expect(g.nodes.every((n) => n.vx === 0 && n.vy === 0)).toBe(true);
  });

  it('drops edges with a missing endpoint but still counts them in the degree', () => {
    const map = new Map([thought('a'), thought('b')].map((t) => [t.id, t]));
    const g = buildThoughtGraph(
      [contradiction('1', 'a', 'b'), contradiction('2', 'a', 'missing')],
      map,
    );
    expect(g.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(g.nodes.find((n) => n.id === 'a')!.degree).toBe(2);
    expect(g.edges.map((e) => e.contradiction.id)).toEqual(['1']);
  });

  it('returns an empty graph for empty input', () => {
    expect(buildThoughtGraph([], new Map())).toEqual({ nodes: [], edges: [] });
  });

  it('is deterministic and does not mutate its inputs', () => {
    const cs = [contradiction('1', 'a', 'b')];
    const map = new Map([thought('a'), thought('b')].map((t) => [t.id, t]));
    const csCopy = structuredClone(cs);
    const mapCopy = structuredClone(map);
    const first = buildThoughtGraph(cs, map);
    expect(buildThoughtGraph(cs, map)).toEqual(first);
    expect(cs).toEqual(csCopy);
    expect(map).toEqual(mapCopy);
  });
});

describe('buildEntityGraph', () => {
  it('sets degree and both radius formulas', () => {
    const g = buildEntityGraph(
      [entity('a', 1), entity('b', 25), entity('c', 10000)],
      [entityEdge('a', 'b'), entityEdge('a', 'c')],
    );
    const by = (id: string) => g.nodes.find((n) => n.id === id)!;
    expect(by('a').degree).toBe(2);
    expect(by('a').r).toBe(DEFAULT_RADIUS); // sqrt(1)*3 = 3 -> floor at 12
    expect(by('b').r).toBe(15); // sqrt(25)*3
    expect(by('c').r).toBe(36); // capped
  });

  it('drops edges whose endpoints are not entities', () => {
    const g = buildEntityGraph(
      [entity('a'), entity('b')],
      [entityEdge('a', 'b'), entityEdge('a', 'x')],
    );
    expect(g.edges).toHaveLength(1);
    expect(g.nodes.find((n) => n.id === 'a')!.degree).toBe(1);
  });

  it('returns an empty graph for empty input', () => {
    expect(buildEntityGraph([], [])).toEqual({ nodes: [], edges: [] });
  });

  it('does not mutate its inputs and gives every node a distinct start', () => {
    const es = Array.from({ length: 50 }, (_, i) => entity(`e${i}`));
    const ed = [entityEdge('e0', 'e1')];
    const esCopy = structuredClone(es);
    const g = buildEntityGraph(es, ed);
    expect(es).toEqual(esCopy);
    expect(new Set(g.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(50);
  });
});

describe('stepSimulation', () => {
  const mk = (): SimNodeBase[] => [
    { id: 'a', x: 400, y: 300, vx: 0, vy: 0, r: 12 },
    { id: 'b', x: 450, y: 320, vx: 1, vy: -1, r: 12 },
    { id: 'c', x: 300, y: 350, vx: 0, vy: 0, r: 12 },
    { id: 'd', x: 5, y: 640, vx: -10, vy: 10, r: 12 },
  ];
  const edges = [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'c' },
    { source: 'a', target: 'missing' },
  ];
  const pick = (ns: SimNodeBase[]) => ns.map(({ x, y, vx, vy }) => [x, y, vx, vy]);

  // Expected values were computed with the pre-refactor tick body.
  it('matches the original formulas after one step', () => {
    const ns = mk();
    stepSimulation(ns, edges, 900, 650);
    const expected = [
      [399.3532962059405, 299.6993852033354, -0.6467037940594859, -0.30061479666461927],
      [451.3452834550638, 319.49809417866857, 1.3452834550637776, -0.5019058213314149],
      [300.327989109595, 349.951030263567, 0.32798910959499517, -0.04896973643297619],
      [12, 638, -8.128318770599286, 8.23799035442901],
    ];
    pick(ns).forEach((row, i) => row.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 9)));
  });

  it('matches the original formulas after five steps', () => {
    const ns = mk();
    for (let i = 0; i < 5; i++) stepSimulation(ns, edges, 900, 650);
    const expected = [
      [392.6569514677498, 296.68168134839937, -2.0713391313906473, -0.9337379561574953],
      [458.4847193830643, 320.76987535289965, 1.8875762645648766, 0.6715932904934268],
      [304.17079080495375, 349.3876564973873, 1.2749895699255605, -0.18234847185755085],
      [12, 638, -3.077945490597844, 3.4713393518841706],
    ];
    pick(ns).forEach((row, i) => row.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 9)));
  });

  it('clamps nodes to the bounds', () => {
    const ns: SimNodeBase[] = [
      { id: 'a', x: -500, y: 5000, vx: 0, vy: 0, r: 12 },
      { id: 'b', x: 5000, y: -500, vx: 0, vy: 0, r: 12 },
    ];
    stepSimulation(ns, [], 900, 650);
    expect(ns[0].x).toBe(DEFAULT_RADIUS);
    expect(ns[0].y).toBe(650 - DEFAULT_RADIUS);
    expect(ns[1].x).toBe(900 - DEFAULT_RADIUS);
    expect(ns[1].y).toBe(DEFAULT_RADIUS);
  });

  it('handles an empty node list', () => {
    expect(() => stepSimulation([], [], 900, 650)).not.toThrow();
  });
});
