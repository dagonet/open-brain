import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import GraphView from './graph-view';
import EntityGraphView from './entity-graph-view';
import type { ContradictionEdge, EntityEdge, EntityNode, ThoughtNode } from './graph-sim';

const thoughts: ThoughtNode[] = ['a', 'b', 'c'].map((id) => ({
  id,
  raw_text: `text ${id}`,
  thought_type: 'decision',
  topics: ['t1'],
  created_at: '2026-01-01T00:00:00Z',
}));
const contradictions: ContradictionEdge[] = [
  {
    id: 'c1',
    thought_a_id: 'a',
    thought_b_id: 'b',
    reason: 'r',
    severity: 3,
    confidence: 0.8,
    status: 'open',
    detected_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'c2',
    thought_a_id: 'b',
    thought_b_id: 'gone',
    reason: 'r',
    severity: 1,
    confidence: 0.5,
    status: 'open',
    detected_at: '2026-01-01T00:00:00Z',
  },
];

const entities: EntityNode[] = ['x', 'y'].map((k) => ({
  entity_key: k,
  display_name: k,
  entity_type: 'tool',
  mention_count: 9,
  thought_count: 1,
  thought_ids: [],
  last_mentioned_at: '2026-01-01T00:00:00Z',
}));
const entityEdges: EntityEdge[] = [
  { source_key: 'x', target_key: 'y', weight: 2, shared_thought_ids: [] },
];

const renderThoughts = (cs: ContradictionEdge[]) =>
  renderToStaticMarkup(
    createElement(GraphView, {
      thoughts,
      contradictions: cs,
      thoughtMap: new Map(thoughts.map((t) => [t.id, t])),
    }),
  );

describe('GraphView (server render)', () => {
  it('renders identical markup twice, with the drawn nodes and edges only', () => {
    const first = renderThoughts(contradictions);
    expect(renderThoughts(contradictions)).toBe(first);
    expect(first.match(/class="node"/g)).toHaveLength(2);
    expect(first.match(/class="edge"/g)).toHaveLength(1);
    expect(first).not.toContain('Loading');
  });

  it('shows the empty state', () => {
    expect(renderThoughts([])).toContain('No contradictions found');
  });
});

describe('EntityGraphView (server render)', () => {
  const render = (es: EntityNode[], ed: EntityEdge[]) =>
    renderToStaticMarkup(createElement(EntityGraphView, { entities: es, edges: ed }));

  it('renders identical markup twice', () => {
    const first = render(entities, entityEdges);
    expect(render(entities, entityEdges)).toBe(first);
    expect(first.match(/class="node"/g)).toHaveLength(2);
    expect(first.match(/class="edge"/g)).toHaveLength(1);
  });

  it('shows the empty state', () => {
    expect(render([], [])).toContain('No entities found');
  });
});
