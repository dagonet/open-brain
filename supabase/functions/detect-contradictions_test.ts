// Handler-level tests for detect-contradictions: how it finds nearest neighbours.
//
// Run (from the repo root; also run in CI, job "Edge Functions (Deno)"):
//   deno test --node-modules-dir=none --allow-env supabase/functions/detect-contradictions_test.ts
//
// The candidate vector must never leave the database: the candidate query names its
// columns (no embedding) and the neighbours come from match_thoughts_for_thought(id),
// which reads the stored embedding in SQL. PostgREST and OpenAI are reached only through
// globalThis.fetch, which is stubbed. All values below are made-up fixtures.

import { handler } from './detect-contradictions/handler.ts';

const SERVICE_KEY = 'fake-service-key-for-tests';
const ENV = {
  SUPABASE_URL: 'http://localhost:54321',
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  OPENAI_API_KEY: 'fake-openai-key-for-tests',
} as const;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function assertEquals<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

interface Recorded {
  path: string;
  method: string;
  url: URL;
  body: string;
}

const candidate = (id: string, text: string) => ({
  id,
  raw_text: text,
  topics: ['x'],
  embedding_model: 'text-embedding-3-small',
  created_at: '2026-10-01T00:00:00Z',
});

// Neighbour rows have the match_thoughts shape (no embedding).
const neighbour = (id: string, text: string, similarity: number) => ({
  id,
  raw_text: text,
  topics: ['x'],
  similarity,
  created_at: '2026-09-01T00:00:00Z',
});

async function run(
  candidates: unknown[],
  neighboursFor: (id: string) => unknown[] | Response,
): Promise<{ stats: Record<string, number>; calls: Recorded[] }> {
  const realFetch = globalThis.fetch;
  const prev = Object.keys(ENV).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(ENV)) Deno.env.set(k, v);
  const calls: Recorded[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input));
    const method = req?.method ?? init?.method ?? 'GET';
    const body = req ? await req.clone().text() : String(init?.body ?? '');
    calls.push({ path: url.pathname, method, url, body });
    if (url.hostname === 'api.openai.com') {
      const judgment = { contradicts: true, severity: 3, confidence: 0.9, reason: 'they differ' };
      return json({ choices: [{ message: { content: JSON.stringify(judgment) } }] });
    }
    if (url.pathname === '/rest/v1/thoughts') return json(candidates);
    if (url.pathname === '/rest/v1/rpc/match_thoughts_for_thought') {
      const out = neighboursFor(JSON.parse(body).p_thought_id);
      return out instanceof Response ? out : json(out);
    }
    if (url.pathname === '/rest/v1/contradictions') return new Response(null, { status: 201 });
    throw new Error(`unexpected fetch ${url.href}`);
  }) as typeof fetch;
  try {
    const res = await handler(
      new Request('http://localhost/functions/v1/detect-contradictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SERVICE_KEY}` },
        body: '{}',
      }),
    );
    assertEquals(res.status, 200, 'status');
    return { stats: await res.json(), calls };
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of prev) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

Deno.test(
  'detect-contradictions: the candidate query names its columns, never the embedding',
  async () => {
    const { calls } = await run([], () => []);
    const query = calls.find((c) => c.path === '/rest/v1/thoughts');
    if (!query) throw new Error('candidate query missing');
    const columns = (query.url.searchParams.get('select') ?? '').split(',').map((c) => c.trim());
    assertEquals(columns.includes('*'), false, 'select *');
    assertEquals(columns.includes('embedding'), false, 'embedding is selected');
    for (const needed of ['id', 'raw_text', 'topics', 'embedding_model', 'created_at']) {
      assertEquals(columns.includes(needed), true, `${needed} is selected`);
    }
  },
);

Deno.test(
  'detect-contradictions: neighbours come from the id-based SQL function, 9 per candidate',
  async () => {
    const { stats, calls } = await run([candidate(A, 'a'), candidate(B, 'b')], () => []);
    const rpcs = calls.filter((c) => c.path === '/rest/v1/rpc/match_thoughts_for_thought');
    assertEquals(rpcs.length, 2, 'one neighbour query per candidate');
    assertEquals(
      JSON.stringify(rpcs.map((c) => JSON.parse(c.body))),
      JSON.stringify([
        { p_thought_id: A, match_count: 9 },
        { p_thought_id: B, match_count: 9 },
      ]),
      'rpc arguments',
    );
    assertEquals(
      calls.some((c) => c.path === '/rest/v1/rpc/match_thoughts'),
      false,
      'match_thoughts (which needs the vector) is not called',
    );
    assertEquals(stats.candidates_scanned, 2, 'candidates_scanned');
    assertEquals(stats.errors, 0, 'errors');
  },
);

Deno.test(
  'detect-contradictions: self and weak neighbours are skipped, a strong one is judged',
  async () => {
    const { stats, calls } = await run([candidate(A, 'a')], () => [
      neighbour(A, 'a', 1),
      neighbour(B, 'b', 0.9),
      neighbour('33333333-3333-4333-8333-333333333333', 'c', 0.5),
    ]);
    assertEquals(stats.pairs_judged, 1, 'pairs_judged');
    assertEquals(stats.contradictions_inserted, 1, 'contradictions_inserted');
    assertEquals(calls.filter((c) => c.url.hostname === 'api.openai.com').length, 1, 'LLM calls');
    // The only OpenAI call is the judge: no re-embedding of the candidate text.
    assertEquals(
      calls.some((c) => c.url.pathname.endsWith('/embeddings')),
      false,
      'no embedding request',
    );
  },
);

Deno.test(
  'detect-contradictions: a failing neighbour query counts one error and goes on',
  async () => {
    const realError = console.error;
    console.error = () => {};
    try {
      const { stats } = await run([candidate(A, 'a')], () =>
        json({ code: '42883', message: 'no such function' }, 404),
      );
      assertEquals(stats.errors, 1, 'errors');
      assertEquals(stats.pairs_judged, 0, 'pairs_judged');
    } finally {
      console.error = realError;
    }
  },
);
