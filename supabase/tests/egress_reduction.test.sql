-- pgTAP tests for migration 020: public.tasks_feed_fingerprint() and
-- public.match_thoughts_for_thought(). Run locally with `supabase test db` (needs
-- `supabase start`). Everything rolls back.
--
-- A test transaction has one now(), so each task is inserted with an old updated_at:
-- a real write moves it to now() (trigger update_tasks_updated_at), a no-op leaves it
-- alone. Each fingerprint is kept in the temp table fp and compared with the one before.

BEGIN;
SELECT plan(19);

CREATE TEMP TABLE fp (step text PRIMARY KEY, v text NOT NULL);

INSERT INTO public.tasks (id, title, status, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000020a1', 'edit me', 'open', '2020-01-01 00:00:00.123456Z'),
  ('00000000-0000-4000-8000-0000000020a2', 'cancel me', 'open', '2020-01-01Z'),
  ('00000000-0000-4000-8000-0000000020a3', 'delete me', 'open', '2020-01-01Z'),
  ('00000000-0000-4000-8000-0000000020a4', 'leave me', 'blocked', '2020-01-01Z');

-- ---------------------------------------------------------------------------
-- tasks_feed_fingerprint: changes
-- ---------------------------------------------------------------------------

INSERT INTO fp VALUES ('base', public.tasks_feed_fingerprint());

UPDATE public.tasks SET title = 'edited' WHERE id = '00000000-0000-4000-8000-0000000020a1';
INSERT INTO fp VALUES ('edit', public.tasks_feed_fingerprint());
SELECT isnt((SELECT v FROM fp WHERE step = 'edit'), (SELECT v FROM fp WHERE step = 'base'),
  'an edit changes the fingerprint');

SELECT is((SELECT status FROM public.task_apply_update('00000000-0000-4000-8000-0000000020a2', p_status => 'cancelled')),
  'cancelled', 'task_apply_update cancels the task');
INSERT INTO fp VALUES ('cancel', public.tasks_feed_fingerprint());
SELECT isnt((SELECT v FROM fp WHERE step = 'cancel'), (SELECT v FROM fp WHERE step = 'edit'),
  'a cancel via task_apply_update changes the fingerprint');

UPDATE public.tasks SET deleted_at = now() WHERE id = '00000000-0000-4000-8000-0000000020a3';
INSERT INTO fp VALUES ('delete', public.tasks_feed_fingerprint());
SELECT isnt((SELECT v FROM fp WHERE step = 'delete'), (SELECT v FROM fp WHERE step = 'cancel'),
  'a soft delete changes the fingerprint');

INSERT INTO public.tasks (id, title, status, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000020a5', 'new', 'open', '2020-01-01Z');
INSERT INTO fp VALUES ('insert', public.tasks_feed_fingerprint());
SELECT isnt((SELECT v FROM fp WHERE step = 'insert'), (SELECT v FROM fp WHERE step = 'delete'),
  'an insert changes the fingerprint');

-- ---------------------------------------------------------------------------
-- tasks_feed_fingerprint: no change
-- ---------------------------------------------------------------------------

SELECT is((SELECT updated_at FROM public.task_apply_update('00000000-0000-4000-8000-0000000020a4', p_note => '')),
  '2020-01-01Z'::timestamptz, 'a blank-note task_apply_update is a no-op');
INSERT INTO fp VALUES ('noop', public.tasks_feed_fingerprint());
SELECT is((SELECT v FROM fp WHERE step = 'noop'), (SELECT v FROM fp WHERE step = 'insert'),
  'a no-op task_apply_update keeps the fingerprint');

INSERT INTO public.tasks (id, title, status, deleted_at) VALUES
  ('00000000-0000-4000-8000-0000000020a6', 'born deleted', 'open', now());
INSERT INTO fp VALUES ('insert deleted', public.tasks_feed_fingerprint());
SELECT is((SELECT v FROM fp WHERE step = 'insert deleted'), (SELECT v FROM fp WHERE step = 'noop'),
  'inserting an already deleted task keeps the fingerprint');

INSERT INTO public.tasks (id, title, status) VALUES
  ('00000000-0000-4000-8000-0000000020a7', 'born cancelled', 'cancelled');
INSERT INTO fp VALUES ('insert cancelled', public.tasks_feed_fingerprint());
SELECT is((SELECT v FROM fp WHERE step = 'insert cancelled'), (SELECT v FROM fp WHERE step = 'noop'),
  'inserting an already cancelled task keeps the fingerprint');

-- ---------------------------------------------------------------------------
-- tasks_feed_fingerprint: session settings do not matter (the updated_at values in
-- the set include now(), which carries microseconds)
-- ---------------------------------------------------------------------------

SET LOCAL TimeZone = 'Pacific/Chatham';
SELECT is(public.tasks_feed_fingerprint(), (SELECT v FROM fp WHERE step = 'noop'),
  'the fingerprint does not depend on TimeZone');
SET LOCAL DateStyle = 'SQL, DMY';
SET LOCAL IntervalStyle = 'sql_standard';
SELECT is(public.tasks_feed_fingerprint(), (SELECT v FROM fp WHERE step = 'noop'),
  'the fingerprint does not depend on DateStyle');
RESET TimeZone;
RESET DateStyle;
RESET IntervalStyle;

-- ---------------------------------------------------------------------------
-- match_thoughts_for_thought
-- Each embedding is sin(i * k) over i = 1..1536, so every thought points in its own
-- direction and the cosine distances do not tie.
-- ---------------------------------------------------------------------------

INSERT INTO public.thoughts (id, raw_text, source, embedding)
SELECT ('00000000-0000-4000-8000-00000000300' || k)::uuid, 'thought ' || k, 'cli',
       (SELECT array_agg(sin(i * k * 0.37)::real ORDER BY i) FROM generate_series(1, 1536) AS i)::vector(1536)
  FROM generate_series(1, 6) AS k;
INSERT INTO public.thoughts (id, raw_text, source, embedding) VALUES
  ('00000000-0000-4000-8000-000000003009', 'no embedding', 'cli', NULL);

SELECT results_eq(
  $$SELECT id, similarity FROM public.match_thoughts_for_thought('00000000-0000-4000-8000-000000003002', 9)$$,
  $$SELECT id, similarity FROM public.match_thoughts(
      (SELECT embedding FROM public.thoughts WHERE id = '00000000-0000-4000-8000-000000003002'),
      9, NULL, NULL, NULL, NULL)$$,
  'match_thoughts_for_thought(id, 9) returns the rows of match_thoughts(embedding, 9, ...) in order');
SELECT ok((SELECT count(*) FROM public.match_thoughts_for_thought('00000000-0000-4000-8000-000000003002', 9)) >= 6,
  'the comparison covers the seeded thoughts');
SELECT is((SELECT id FROM public.match_thoughts_for_thought('00000000-0000-4000-8000-000000003002', 1)),
  '00000000-0000-4000-8000-000000003002'::uuid, 'the thought itself comes first');
SELECT is_empty(
  $$SELECT * FROM public.match_thoughts_for_thought('00000000-0000-4000-8000-0000000030ff', 9)$$,
  'an unknown id returns no rows');
SELECT is_empty(
  $$SELECT * FROM public.match_thoughts_for_thought('00000000-0000-4000-8000-000000003009', 9)$$,
  'a NULL embedding returns no rows');

-- ---------------------------------------------------------------------------
-- privileges
-- ---------------------------------------------------------------------------

SELECT is(has_function_privilege('anon', 'public.tasks_feed_fingerprint()', 'EXECUTE')
  OR has_function_privilege('authenticated', 'public.tasks_feed_fingerprint()', 'EXECUTE'),
  false, 'anon and authenticated cannot execute tasks_feed_fingerprint');
SELECT is(has_function_privilege('anon', 'public.match_thoughts_for_thought(uuid,int)', 'EXECUTE')
  OR has_function_privilege('authenticated', 'public.match_thoughts_for_thought(uuid,int)', 'EXECUTE'),
  false, 'anon and authenticated cannot execute match_thoughts_for_thought');
SELECT is(has_function_privilege('service_role', 'public.tasks_feed_fingerprint()', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.match_thoughts_for_thought(uuid,int)', 'EXECUTE'),
  true, 'service_role can execute both');

SELECT * FROM finish();
ROLLBACK;
