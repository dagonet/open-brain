-- pgTAP tests for public.tasks.number (migration 021, #139).
-- Run locally with `supabase test db` (needs `supabase start`). Everything rolls back.
--
-- The sequence survives a rollback, so numbers are only compared with each other,
-- never with a fixed value.

BEGIN;
SELECT plan(19);

SELECT col_type_is('public', 'tasks', 'number', 'integer', 'number is an integer');
SELECT col_not_null('public', 'tasks', 'number', 'number is not null');
SELECT col_is_unique('public', 'tasks', 'number', 'number is unique');
SELECT is((SELECT attidentity::text FROM pg_catalog.pg_attribute
            WHERE attrelid = 'public.tasks'::regclass AND attname = 'number' AND NOT attisdropped),
  'a', 'number is GENERATED ALWAYS');

-- rising, and never reused
INSERT INTO public.tasks (id, title) VALUES ('00000000-0000-4000-8000-000000000001', 'first');
INSERT INTO public.tasks (id, title) VALUES ('00000000-0000-4000-8000-000000000002', 'second');
SELECT cmp_ok((SELECT number FROM public.tasks WHERE title = 'second'), '>',
  (SELECT number FROM public.tasks WHERE title = 'first'), 'a later task has a greater number');

CREATE TEMP TABLE highest AS SELECT max(number) AS n FROM public.tasks;
DELETE FROM public.tasks WHERE number = (SELECT n FROM highest);
INSERT INTO public.tasks (id, title) VALUES ('00000000-0000-4000-8000-000000000003', 'third');
SELECT cmp_ok((SELECT number FROM public.tasks WHERE title = 'third'), '>', (SELECT n FROM highest),
  'the number of a hard-deleted task is not reused');

-- no client sets or changes a number
SELECT throws_ok($$INSERT INTO public.tasks (title, number) VALUES ('chosen', 5)$$,
  '428C9', NULL, 'an insert cannot choose the number');
SELECT throws_ok($$UPDATE public.tasks SET number = 5 WHERE title = 'first'$$,
  '428C9', NULL, 'an update cannot change the number');

-- service_role inserts without any sequence privilege
REVOKE ALL ON SEQUENCE public.tasks_number_seq FROM service_role;
SET LOCAL ROLE service_role;
INSERT INTO public.tasks (id, title) VALUES ('00000000-0000-4000-8000-000000000004', 'by service_role');
RESET ROLE;
SELECT isnt((SELECT number FROM public.tasks WHERE title = 'by service_role'), NULL,
  'service_role needs no sequence privilege to get a number');

-- task_apply_update returns the number and cannot change it
SELECT is((SELECT number FROM public.task_apply_update('00000000-0000-4000-8000-000000000001', p_note => 'x')),
  (SELECT number FROM public.tasks WHERE title = 'first'), 'task_apply_update returns the number');
CREATE TEMP TABLE before_cancel AS SELECT number AS n FROM public.tasks WHERE title = 'first';
SELECT is((SELECT number FROM public.task_apply_update('00000000-0000-4000-8000-000000000001', p_status => 'cancelled')),
  (SELECT n FROM before_cancel), 'cancelling keeps the number');
SELECT throws_ok(
  $$SELECT * FROM public.task_apply_update('00000000-0000-4000-8000-000000000003', p_patch => '{"number":5}')$$,
  'P0001', NULL, 'p_patch does not take number');

SELECT is((SELECT tgenabled::text FROM pg_catalog.pg_trigger
            WHERE tgrelid = 'public.tasks'::regclass AND tgname = 'update_tasks_updated_at'),
  'O', 'the updated_at trigger is enabled');

SELECT ok(NOT has_sequence_privilege(r, 'public.tasks_number_seq', p), r || ' has no ' || p || ' on the sequence')
  FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p;

SELECT * FROM finish();
ROLLBACK;
