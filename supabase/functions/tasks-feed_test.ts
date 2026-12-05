// Handler-level tests for the tasks-feed edge function.
//
// Run (from the repo root; also run in CI, job "Edge Functions (Deno)"):
//   deno test --node-modules-dir=none --allow-env supabase/functions/tasks-feed_test.ts
//
// The database is reached only through globalThis.fetch (supabase-js -> PostgREST),
// so a recorded fetch call means the handler started work. Auth failures, the
// method check and a missing secret must all answer with zero fetch calls.
// All values below are made-up fixtures.

import { digestsEqual, handler } from './tasks-feed/handler.ts';

const FEED_TOKEN = 'feed-token-for-tests-0123456789abcdef';
// Wrong tokens whose SHA-256 matches the digest of FEED_TOKEN at exactly one byte
// position (byte 0 and byte 31). A comparison that looks at only the first byte, or
// only the last one, accepts them; the fixture test below checks the property.
const FIRST_BYTE_ONLY_TOKEN = 'wrong-token-65';
const LAST_BYTE_ONLY_TOKEN = 'wrong-token-201';
const FAKE_SERVICE_KEY = 'fake-service-key-for-tests';
const FAKE_URL = 'http://localhost:54321';
const SELECT = 'id,project,title,status,priority,metadata,updated_at';

interface FetchCall {
  url: URL;
  method: string;
  headers: Headers;
}

interface Stubs {
  // undefined: leave the secret unset. Anything else is set as given (including '').
  token?: string;
  supabaseUrl?: string;
  // Answers the stubbed fetch. The default fails the test run when fetch is reached.
  respond?: (call: FetchCall) => Response | Promise<Response>;
  // What the tasks_feed_fingerprint RPC answers. A string is the fingerprint itself;
  // 'missing' (the default) is PostgREST's "function not found" (migration 020 not
  // applied), which sends the handler down the body-hash fallback; 'null' answers JSON
  // null and 'throw' a network error. RPC calls are kept out of the returned fetch calls
  // and collected in rpcCalls, so tests about the task query count only that query.
  fingerprint?: string;
}

const ENV_NAMES = ['TASKS_FEED_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL'] as const;
const RPC_PATH = '/rest/v1/rpc/tasks_feed_fingerprint';
let rpcCalls: FetchCall[] = [];

function fingerprintResponse(mode: string): Promise<Response> {
  if (mode === 'throw') return Promise.reject(new TypeError('network down (internal detail)'));
  if (mode === 'missing') {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          code: 'PGRST202',
          message: 'Could not find the function public.tasks_feed_fingerprint without parameters',
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      ),
    );
  }
  const value = mode === 'null' ? null : mode;
  return Promise.resolve(
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

// Runs fn with env + fetch stubbed; returns the fetch calls it made (RPC calls aside).
async function withStubs(stubs: Stubs, fn: () => Promise<void>): Promise<FetchCall[]> {
  const realFetch = globalThis.fetch;
  const prev = ENV_NAMES.map((name) => [name, Deno.env.get(name)] as const);
  const calls: FetchCall[] = [];
  rpcCalls = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const call: FetchCall = {
      url: new URL(req ? req.url : String(input)),
      method: req ? req.method : (init?.method ?? 'GET'),
      headers: new Headers(req ? req.headers : init?.headers),
    };
    if (!stubs.respond) {
      calls.push(call);
      return Promise.reject(new Error('fetch must not be reached in this test'));
    }
    if (call.url.pathname === RPC_PATH) {
      rpcCalls.push(call);
      return fingerprintResponse(stubs.fingerprint ?? 'missing');
    }
    calls.push(call);
    return Promise.resolve(stubs.respond(call));
  }) as typeof fetch;
  for (const name of ENV_NAMES) Deno.env.delete(name);
  if (stubs.token !== undefined) Deno.env.set('TASKS_FEED_TOKEN', stubs.token);
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', FAKE_SERVICE_KEY);
  Deno.env.set('SUPABASE_URL', stubs.supabaseUrl ?? FAKE_URL);
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [name, value] of prev) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
  return calls;
}

function request(method: string, authorization?: string, ifNoneMatch?: string): Request {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.Authorization = authorization;
  if (ifNoneMatch !== undefined) headers['If-None-Match'] = ifNoneMatch;
  return new Request('http://localhost/functions/v1/tasks-feed', { method, headers });
}

function assertEquals<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertNoLeak(text: string, secret: string, msg: string) {
  if (text.includes(secret)) throw new Error(`${msg}: response leaks ${secret}`);
}

async function sha256(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

// Byte positions at which two equally long arrays hold the same value.
function equalPositions(a: Uint8Array, b: Uint8Array): number[] {
  return [...a.keys()].filter((i) => a[i] === b[i]);
}

// ---------------------------------------------------------------------------
// Digest comparison: every byte counts, wherever the difference sits.
// ---------------------------------------------------------------------------

const DIGEST_A = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 1) & 0xff);

function digestDifferingAt(positions: number[]): Uint8Array {
  const copy = DIGEST_A.slice();
  for (const i of positions) copy[i] ^= 0x01;
  return copy;
}

Deno.test('digestsEqual: equal digests (distinct arrays) are equal', () => {
  assertEquals(digestsEqual(DIGEST_A, DIGEST_A.slice()), true, 'equal');
});

Deno.test('digestsEqual: digests that differ at byte 0 only are not equal', () => {
  assertEquals(digestsEqual(DIGEST_A, digestDifferingAt([0])), false, 'equal');
});

Deno.test('digestsEqual: digests that differ at a middle byte only are not equal', () => {
  assertEquals(digestsEqual(DIGEST_A, digestDifferingAt([16])), false, 'equal');
});

Deno.test('digestsEqual: digests that differ at the last byte only are not equal', () => {
  assertEquals(digestsEqual(DIGEST_A, digestDifferingAt([31])), false, 'equal');
});

Deno.test('digestsEqual: a difference at any single position is detected', () => {
  for (let i = 0; i < DIGEST_A.length; i++) {
    assertEquals(digestsEqual(DIGEST_A, digestDifferingAt([i])), false, `differ at byte ${i}`);
  }
});

Deno.test('digestsEqual: digests that differ in every byte are not equal', () => {
  const all = [...DIGEST_A.keys()];
  assertEquals(digestsEqual(DIGEST_A, digestDifferingAt(all)), false, 'equal');
});

Deno.test('digestsEqual: arrays of different length are not equal', () => {
  assertEquals(digestsEqual(DIGEST_A, DIGEST_A.slice(0, 31)), false, 'shorter');
  assertEquals(digestsEqual(DIGEST_A.slice(0, 31), DIGEST_A), false, 'longer');
});

Deno.test(
  'tasks-feed fixtures: the collision tokens share exactly one digest byte with the right token',
  async () => {
    const right = await sha256(FEED_TOKEN);
    const first = equalPositions(await sha256(FIRST_BYTE_ONLY_TOKEN), right);
    const last = equalPositions(await sha256(LAST_BYTE_ONLY_TOKEN), right);
    assertEquals(JSON.stringify(first), '[0]', 'positions shared by the first-byte token');
    assertEquals(JSON.stringify(last), '[31]', 'positions shared by the last-byte token');
  },
);

// ---------------------------------------------------------------------------
// Missing or too short secret: fail closed, before anything else.
// ---------------------------------------------------------------------------

const MIN_SECRET_LENGTH = 32;
const SHORT_SECRET = 'a'.repeat(MIN_SECRET_LENGTH - 1);

const missingSecrets: Array<[string, string | undefined, string | undefined]> = [
  ['unset', undefined, `Bearer ${FEED_TOKEN}`],
  // An empty secret must not let an empty bearer (or anything else) compare equal.
  ['empty', '', 'Bearer '],
  ['empty with a bearer', '', `Bearer ${FEED_TOKEN}`],
  // A guessable secret is a misconfiguration even when the caller presents it exactly.
  ['shorter than 32 characters', SHORT_SECRET, `Bearer ${SHORT_SECRET}`],
];

for (const [label, token, header] of missingSecrets) {
  for (const method of ['GET', 'POST']) {
    Deno.test(
      `tasks-feed: ${method} gets 500 and no work when TASKS_FEED_TOKEN is ${label}`,
      async () => {
        const calls = await withStubs({ token }, async () => {
          const res = await handler(request(method, header));
          assertEquals(res.status, 500, 'status');
          assertEquals(res.headers.get('Content-Type'), 'application/json', 'content-type');
          const body = await res.json();
          assertEquals(body.error, 'Server misconfigured', 'error');
        });
        assertEquals(calls.length, 0, 'fetch calls');
      },
    );
  }
}

Deno.test('tasks-feed: a secret of exactly 32 characters is accepted', async () => {
  const secret = 'b'.repeat(MIN_SECRET_LENGTH);
  await withStubs({ token: secret, respond: () => postgrestOk([]) }, async () => {
    const res = await handler(request('GET', `Bearer ${secret}`));
    assertEquals(res.status, 200, 'status');
    assertEquals(await res.text(), '[]', 'body');
  });
});

// ---------------------------------------------------------------------------
// Authentication: 401 and no work.
// ---------------------------------------------------------------------------

const rejected: Array<[string, string | undefined]> = [
  ['no Authorization header', undefined],
  ['non-Bearer scheme', `Basic ${FEED_TOKEN}`],
  ['scheme without a token', 'Bearer'],
  ['empty bearer', 'Bearer '],
  ['wrong token', 'Bearer not-the-feed-token'],
  [
    'wrong token whose hash shares only the first byte with the right one',
    `Bearer ${FIRST_BYTE_ONLY_TOKEN}`,
  ],
  [
    'wrong token whose hash shares only the last byte with the right one',
    `Bearer ${LAST_BYTE_ONLY_TOKEN}`,
  ],
  ['token that is a prefix of the right one', `Bearer ${FEED_TOKEN.slice(0, -1)}`],
  ['right token plus extra characters', `Bearer ${FEED_TOKEN}x`],
  ['right token as a prefix of a longer value', `Bearer ${FEED_TOKEN}.signature`],
  ['the service-role key', `Bearer ${FAKE_SERVICE_KEY}`],
  ['a JWT claiming the service role', `Bearer ${jwt({ role: 'service_role' })}`],
];

function jwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.signature`;
}

for (const [label, header] of rejected) {
  Deno.test(`tasks-feed: 401 and no work for ${label}`, async () => {
    const calls = await withStubs({ token: FEED_TOKEN }, async () => {
      const res = await handler(request('GET', header));
      assertEquals(res.status, 401, 'status');
      assertEquals(res.headers.get('Content-Type'), 'application/json', 'content-type');
      const text = await res.text();
      assertEquals(JSON.parse(text).error, 'Unauthorized', 'error');
      assertNoLeak(text, FEED_TOKEN, 'body');
    });
    assertEquals(calls.length, 0, 'fetch calls');
  });
}

// ---------------------------------------------------------------------------
// Method check runs after auth: 401 for the unauthenticated, 405 for the authenticated.
// ---------------------------------------------------------------------------

Deno.test('tasks-feed: 401 (not 405) for an unauthenticated POST', async () => {
  const calls = await withStubs({ token: FEED_TOKEN }, async () => {
    const res = await handler(request('POST'));
    assertEquals(res.status, 401, 'status');
  });
  assertEquals(calls.length, 0, 'fetch calls');
});

Deno.test('tasks-feed: 401 (not 405) for a POST with a wrong token', async () => {
  const calls = await withStubs({ token: FEED_TOKEN }, async () => {
    const res = await handler(request('POST', 'Bearer not-the-feed-token'));
    assertEquals(res.status, 401, 'status');
  });
  assertEquals(calls.length, 0, 'fetch calls');
});

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  Deno.test(`tasks-feed: 405 and no work for ${method} with the right token`, async () => {
    const calls = await withStubs({ token: FEED_TOKEN }, async () => {
      const res = await handler(request(method, `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 405, 'status');
      assertEquals(res.headers.get('Content-Type'), 'application/json', 'content-type');
      assertEquals(res.headers.get('Allow'), 'GET', 'allow');
      await res.body?.cancel();
    });
    assertEquals(calls.length, 0, 'fetch calls');
  });
}

// ---------------------------------------------------------------------------
// GET with the right token: query the tasks table and pass the rows through.
// ---------------------------------------------------------------------------

const ROWS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    project: 'example-project',
    title: 'Write the example',
    status: 'in_progress',
    priority: 2,
    metadata: { labels: ['a', 'b'], nested: { n: 1, flag: true, none: null } },
    updated_at: '2026-10-01T12:34:56.789012+00:00',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    project: null,
    title: 'Task with null project and priority',
    status: 'open',
    priority: null,
    metadata: {},
    updated_at: '2026-09-30T00:00:00+00:00',
  },
];

function postgrestOk(rows: unknown): Response {
  return new Response(JSON.stringify(rows), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

Deno.test(
  'tasks-feed: 200 with the PostgREST rows unchanged for GET with the right token',
  async () => {
    const calls = await withStubs(
      { token: FEED_TOKEN, respond: () => postgrestOk(ROWS) },
      async () => {
        const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
        assertEquals(res.status, 200, 'status');
        assertEquals(res.headers.get('Content-Type'), 'application/json', 'content-type');
        const text = await res.text();
        const body = JSON.parse(text);
        assertEquals(Array.isArray(body), true, 'body is an array');
        assertEquals(text, JSON.stringify(ROWS), 'body');
        assertNoLeak(text, FEED_TOKEN, 'body');
      },
    );

    assertEquals(calls.length, 1, 'fetch calls');
    const call = calls[0];
    assertEquals(call.method, 'GET', 'method');
    assertEquals(call.url.origin, FAKE_URL, 'origin');
    assertEquals(call.url.pathname, '/rest/v1/tasks', 'path');
    assertEquals(call.url.searchParams.get('select'), SELECT, 'select');
    assertEquals(call.url.searchParams.get('deleted_at'), 'is.null', 'deleted_at filter');
    assertEquals(call.url.searchParams.get('status'), 'neq.cancelled', 'status filter');
    assertEquals(call.url.searchParams.get('limit'), '2000', 'limit');
    assertEquals(
      [...call.url.searchParams.keys()].sort().join(','),
      'deleted_at,limit,order,select,status',
      'query parameters',
    );
    // The database is queried as the service role; the feed token never leaves the function.
    assertEquals(call.headers.get('apikey'), FAKE_SERVICE_KEY, 'apikey header');
    assertEquals(call.headers.get('Authorization'), `Bearer ${FAKE_SERVICE_KEY}`, 'authorization');
    assertNoLeak(call.url.href, FEED_TOKEN, 'outbound url');
    for (const [, value] of call.headers) assertNoLeak(value, FEED_TOKEN, 'outbound header');
  },
);

function postgrestWithRange(rows: unknown[], contentRange: string): Response {
  return new Response(JSON.stringify(rows), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Content-Range': contentRange },
  });
}

Deno.test(
  'tasks-feed: query is ordered newest first with an id tiebreaker and asks for a count',
  async () => {
    const calls = await withStubs(
      { token: FEED_TOKEN, respond: () => postgrestOk([]) },
      async () => {
        await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      },
    );
    assertEquals(calls.length, 1, 'fetch calls');
    assertEquals(calls[0].url.searchParams.get('order'), 'updated_at.desc,id.asc', 'order');
    const prefer = calls[0].headers.get('Prefer') ?? '';
    assertEquals(prefer.includes('count=exact'), true, `Prefer header (${prefer})`);
  },
);

Deno.test('tasks-feed: X-Truncated is true when more rows match than were returned', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  await withStubs(
    { token: FEED_TOKEN, respond: () => postgrestWithRange(rows, '0-1/5') },
    async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 200, 'status');
      assertEquals(res.headers.get('X-Total-Count'), '5', 'X-Total-Count');
      assertEquals(res.headers.get('X-Truncated'), 'true', 'X-Truncated');
      assertEquals(await res.text(), JSON.stringify(rows), 'body unchanged');
    },
  );
});

Deno.test('tasks-feed: a Content-Range with an unknown total leaves both headers out', async () => {
  const rows = [{ id: 'a' }];
  await withStubs(
    { token: FEED_TOKEN, respond: () => postgrestWithRange(rows, '0-0/*') },
    async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 200, 'status');
      assertEquals(res.headers.get('X-Total-Count'), null, 'X-Total-Count');
      assertEquals(res.headers.get('X-Truncated'), null, 'X-Truncated');
      assertEquals(await res.text(), JSON.stringify(rows), 'body unchanged');
    },
  );
});

Deno.test('tasks-feed: no Content-Range at all leaves both headers out', async () => {
  const rows = [{ id: 'a' }];
  await withStubs({ token: FEED_TOKEN, respond: () => postgrestOk(rows) }, async () => {
    const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
    assertEquals(res.status, 200, 'status');
    assertEquals(res.headers.get('X-Total-Count'), null, 'X-Total-Count');
    assertEquals(res.headers.get('X-Truncated'), null, 'X-Truncated');
    assertEquals(await res.text(), JSON.stringify(rows), 'body unchanged');
  });
});

Deno.test('tasks-feed: X-Truncated is false when every matching row was returned', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  await withStubs(
    { token: FEED_TOKEN, respond: () => postgrestWithRange(rows, '0-1/2') },
    async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.headers.get('X-Total-Count'), '2', 'X-Total-Count');
      assertEquals(res.headers.get('X-Truncated'), 'false', 'X-Truncated');
      assertEquals(await res.text(), JSON.stringify(rows), 'body unchanged');
    },
  );
});

Deno.test('tasks-feed: an empty result reports a total of 0, not truncated', async () => {
  await withStubs({ token: FEED_TOKEN, respond: () => postgrestWithRange([], '*/0') }, async () => {
    const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
    assertEquals(res.headers.get('X-Total-Count'), '0', 'X-Total-Count');
    assertEquals(res.headers.get('X-Truncated'), 'false', 'X-Truncated');
    assertEquals(await res.text(), '[]', 'body');
  });
});

Deno.test('tasks-feed: 200 with an empty array when there are no tasks', async () => {
  await withStubs({ token: FEED_TOKEN, respond: () => postgrestOk([]) }, async () => {
    const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
    assertEquals(res.status, 200, 'status');
    assertEquals(await res.text(), '[]', 'body');
  });
});

// ---------------------------------------------------------------------------
// Database failures: 500 with a generic message.
// ---------------------------------------------------------------------------

Deno.test('tasks-feed: 500 with a generic message when PostgREST returns an error', async () => {
  const internal = 'permission denied for table tasks (internal detail)';
  const calls = await withStubs(
    {
      token: FEED_TOKEN,
      respond: () =>
        new Response(
          JSON.stringify({ code: '42501', message: internal, details: null, hint: null }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    },
    async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 500, 'status');
      assertEquals(res.headers.get('Content-Type'), 'application/json', 'content-type');
      const text = await res.text();
      assertEquals(JSON.parse(text).error, 'Internal error', 'error');
      assertNoLeak(text, internal, 'body');
      assertNoLeak(text, '42501', 'body');
      assertNoLeak(text, FEED_TOKEN, 'body');
    },
  );
  assertEquals(calls.length, 1, 'fetch calls');
});

Deno.test('tasks-feed: 500 with a generic message when the database call throws', async () => {
  await withStubs(
    {
      token: FEED_TOKEN,
      respond: () => {
        throw new Error('connection refused (internal detail)');
      },
    },
    async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 500, 'status');
      const text = await res.text();
      assertEquals(JSON.parse(text).error, 'Internal error', 'error');
      assertNoLeak(text, 'internal detail', 'body');
    },
  );
});

Deno.test(
  'tasks-feed: 500 with a generic message when the Supabase client cannot be created',
  async () => {
    const calls = await withStubs({ token: FEED_TOKEN, supabaseUrl: 'not a url' }, async () => {
      const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
      assertEquals(res.status, 500, 'status');
      assertEquals(JSON.parse(await res.text()).error, 'Internal error', 'error');
    });
    assertEquals(calls.length, 0, 'fetch calls');
  },
);

Deno.test('tasks-feed: 500 and no work when the Supabase URL is missing', async () => {
  const calls = await withStubs({ token: FEED_TOKEN, supabaseUrl: '' }, async () => {
    const res = await handler(request('GET', `Bearer ${FEED_TOKEN}`));
    assertEquals(res.status, 500, 'status');
    assertEquals(JSON.parse(await res.text()).error, 'Server misconfigured', 'error');
  });
  assertEquals(calls.length, 0, 'fetch calls');
});

// ---------------------------------------------------------------------------
// Conditional GET: ETag / If-None-Match / 304.
// ---------------------------------------------------------------------------

const FINGERPRINT = '0123456789abcdef0123456789abcdef';
const AUTH = `Bearer ${FEED_TOKEN}`;

async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256(input);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The fallback tag: shape version plus SHA-256 of `<count>:<body>`. count is what
// supabase-js parsed from Content-Range (null when the header is absent).
async function fallbackTag(count: number | null, rows: unknown): Promise<string> {
  return `"v1-${await sha256Hex(`${count}:${JSON.stringify(rows)}`)}"`;
}

Deno.test('tasks-feed etag: a 200 carries the database fingerprint as a strong ETag', async () => {
  await withStubs(
    { token: FEED_TOKEN, fingerprint: FINGERPRINT, respond: () => postgrestOk(ROWS) },
    async () => {
      const res = await handler(request('GET', AUTH));
      assertEquals(res.status, 200, 'status');
      assertEquals(res.headers.get('ETag'), `"v1-${FINGERPRINT}"`, 'ETag');
      assertEquals(await res.text(), JSON.stringify(ROWS), 'body unchanged');
    },
  );
  assertEquals(rpcCalls.length, 1, 'rpc calls');
  assertEquals(rpcCalls[0].method, 'POST', 'rpc method');
  assertEquals(rpcCalls[0].headers.get('apikey'), FAKE_SERVICE_KEY, 'rpc runs as service role');
});

Deno.test('tasks-feed etag: a changed fingerprint gives a different ETag', async () => {
  const tags: Array<string | null> = [];
  for (const fingerprint of ['aaaa', 'bbbb']) {
    await withStubs(
      { token: FEED_TOKEN, fingerprint, respond: () => postgrestOk([]) },
      async () => {
        const res = await handler(request('GET', AUTH));
        tags.push(res.headers.get('ETag'));
        await res.text();
      },
    );
  }
  assertEquals(tags[0] !== tags[1], true, `ETags differ (${tags.join(' vs ')})`);
});

const matching: Array<[string, string]> = [
  ['the exact strong tag', `"v1-${FINGERPRINT}"`],
  ['a weak validator of the same tag', `W/"v1-${FINGERPRINT}"`],
  ['a list holding the tag', `"other", "v1-${FINGERPRINT}"`],
  ['a list with weak tags and no spaces', `W/"other",W/"v1-${FINGERPRINT}"`],
  ['the wildcard', '*'],
];

for (const [label, header] of matching) {
  Deno.test(`tasks-feed etag: If-None-Match with ${label} gets 304 and no list query`, async () => {
    const calls = await withStubs(
      { token: FEED_TOKEN, fingerprint: FINGERPRINT, respond: () => postgrestOk(ROWS) },
      async () => {
        const res = await handler(request('GET', AUTH, header));
        assertEquals(res.status, 304, 'status');
        assertEquals(res.headers.get('ETag'), `"v1-${FINGERPRINT}"`, 'ETag');
        assertEquals(res.headers.get('X-Total-Count'), null, 'X-Total-Count');
        assertEquals(res.headers.get('X-Truncated'), null, 'X-Truncated');
        assertEquals(await res.text(), '', 'empty body');
      },
    );
    assertEquals(calls.length, 0, 'the task list is not fetched on a 304');
  });
}

const notMatching: Array<[string, string]> = [
  ['another tag', '"stale"'],
  ['a tag that only contains the current one', `"xv1-${FINGERPRINT}"`],
  ['the unquoted value', `v1-${FINGERPRINT}`],
  ['the unversioned tag of an older deploy', `"${FINGERPRINT}"`],
  ['an empty value', ''],
];

for (const [label, header] of notMatching) {
  Deno.test(`tasks-feed etag: If-None-Match with ${label} gets the full 200`, async () => {
    const calls = await withStubs(
      { token: FEED_TOKEN, fingerprint: FINGERPRINT, respond: () => postgrestOk(ROWS) },
      async () => {
        const res = await handler(request('GET', AUTH, header));
        assertEquals(res.status, 200, 'status');
        assertEquals(res.headers.get('ETag'), `"v1-${FINGERPRINT}"`, 'ETag');
        assertEquals(await res.text(), JSON.stringify(ROWS), 'body');
      },
    );
    assertEquals(calls.length, 1, 'the task list is fetched');
  });
}

Deno.test('tasks-feed etag: a 401 and a 405 win over a matching If-None-Match', async () => {
  await withStubs(
    { token: FEED_TOKEN, fingerprint: FINGERPRINT, respond: () => postgrestOk([]) },
    async () => {
      const denied = await handler(request('GET', 'Bearer wrong-token', '*'));
      assertEquals(denied.status, 401, 'wrong token');
      assertEquals(denied.headers.get('ETag'), null, '401 has no ETag');
      await denied.text();
      const post = await handler(request('POST', AUTH, '*'));
      assertEquals(post.status, 405, 'wrong method');
      await post.text();
    },
  );
  assertEquals(rpcCalls.length, 0, 'no rpc before the auth and method checks');
});

Deno.test('tasks-feed etag fallback: a missing RPC hashes the body into the ETag', async () => {
  const expected = await fallbackTag(null, ROWS);
  const calls = await withStubs(
    { token: FEED_TOKEN, respond: () => postgrestOk(ROWS) },
    async () => {
      const res = await handler(request('GET', AUTH));
      assertEquals(res.status, 200, 'status');
      assertEquals(res.headers.get('ETag'), expected, 'ETag is the SHA-256 of the body');
      assertEquals(await res.text(), JSON.stringify(ROWS), 'body unchanged');
    },
  );
  assertEquals(calls.length, 1, 'fetch calls');
});

Deno.test('tasks-feed etag fallback: a matching body hash gets 304 with no body', async () => {
  const etag = await fallbackTag(null, ROWS);
  await withStubs({ token: FEED_TOKEN, respond: () => postgrestOk(ROWS) }, async () => {
    const res = await handler(request('GET', AUTH, etag));
    assertEquals(res.status, 304, 'status');
    assertEquals(res.headers.get('ETag'), etag, 'ETag');
    assertEquals(res.headers.get('X-Total-Count'), null, 'X-Total-Count');
    assertEquals(await res.text(), '', 'empty body');
  });
});

Deno.test('tasks-feed etag fallback: a changed task changes the body hash', async () => {
  const changed = [{ ...ROWS[0], status: 'done' }, ...ROWS.slice(1)];
  const tags: Array<string | null> = [];
  for (const rows of [ROWS, changed]) {
    await withStubs({ token: FEED_TOKEN, respond: () => postgrestOk(rows) }, async () => {
      const res = await handler(request('GET', AUTH));
      tags.push(res.headers.get('ETag'));
      await res.text();
    });
  }
  assertEquals(tags[0] !== tags[1], true, 'ETags differ');
});

Deno.test(
  'tasks-feed etag fallback: a changed total with the same body changes the tag',
  async () => {
    const tags: Array<string | null> = [];
    for (const range of ['0-1/2', '0-1/3']) {
      await withStubs(
        { token: FEED_TOKEN, respond: () => postgrestWithRange(ROWS, range) },
        async () => {
          const res = await handler(request('GET', AUTH));
          tags.push(res.headers.get('ETag'));
          await res.text();
        },
      );
    }
    assertEquals(tags[0], await fallbackTag(2, ROWS), 'tag hashes the count with the body');
    assertEquals(tags[0] !== tags[1], true, 'ETags differ');
  },
);

for (const mode of ['null', 'throw']) {
  Deno.test(
    `tasks-feed etag fallback: an RPC answer of "${mode}" falls back, no failure`,
    async () => {
      const expected = await fallbackTag(null, ROWS);
      await withStubs(
        { token: FEED_TOKEN, fingerprint: mode, respond: () => postgrestOk(ROWS) },
        async () => {
          const res = await handler(request('GET', AUTH));
          assertEquals(res.status, 200, 'status');
          assertEquals(res.headers.get('ETag'), expected, 'ETag');
          assertNoLeak(await res.text(), 'internal detail', 'body');
        },
      );
    },
  );
}

Deno.test('tasks-feed etag fallback: the RPC failure is logged once, without secrets', async () => {
  const realError = console.error;
  const realWarn = console.warn;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => void logged.push(args.join(' '));
  console.warn = (...args: unknown[]) => void logged.push(args.join(' '));
  try {
    await withStubs({ token: FEED_TOKEN, respond: () => postgrestOk(ROWS) }, async () => {
      const res = await handler(request('GET', AUTH));
      await res.text();
    });
  } finally {
    console.error = realError;
    console.warn = realWarn;
  }
  assertEquals(logged.length, 1, `log lines (${logged.join(' | ')})`);
  assertNoLeak(logged[0], FEED_TOKEN, 'log');
  assertNoLeak(logged[0], FAKE_SERVICE_KEY, 'log');
});

Deno.test(
  'tasks-feed etag fallback: a failing list query is still a 500 after an RPC miss',
  async () => {
    await withStubs(
      {
        token: FEED_TOKEN,
        respond: () =>
          new Response(JSON.stringify({ code: '42501', message: 'denied' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
      },
      async () => {
        const res = await handler(request('GET', AUTH, '*'));
        assertEquals(res.status, 500, 'status');
        assertEquals(JSON.parse(await res.text()).error, 'Internal error', 'error');
      },
    );
  },
);
