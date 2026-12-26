-- Migration 021: tasks.number, a short permanent number for every task (#139).
--
-- Commits, pull requests and people need a short name for a task (T-12). The database
-- assigns it: an identity column, unique across all projects, rising and never reused
-- (it can have gaps). Existing tasks, soft-deleted ones included, are numbered by
-- created_at, id, and the sequence continues after the highest. The backfill leaves
-- updated_at alone (the update_tasks_updated_at trigger is off while it runs).
--
-- Security: GENERATED ALWAYS, so no client can set or change a number. An identity
-- insert does not check sequence privileges, so service_role needs no grant. Supabase's
-- default privileges give authenticated the new sequence; it is revoked (note at the end
-- of migration 018). The RLS policies and table grants cover the new column.
--
-- Idempotent: a re-run finds the column and leaves the column and the sequence alone.
-- Apply this migration BEFORE rebuilding the MCP server and CLI.
--
-- Rollback:
--   ALTER TABLE public.tasks DROP COLUMN number;
-- Warning: applying 021 again afterwards may number tasks differently from what commits
-- and pull requests already say.
-- To apply 021 again later, first mark it as not applied: `supabase migration repair
-- --status reverted 021 --remote` (on CLI 2.x `--linked`), then `supabase db push --remote`.

DO $$
BEGIN
  -- A re-run must not touch the sequence: setval(max) after a hard delete would reuse a number.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
              WHERE attrelid = 'public.tasks'::regclass AND attname = 'number' AND NOT attisdropped) THEN
    RETURN;
  END IF;

  -- Takes ACCESS EXCLUSIVE until commit, so no insert slips in between the steps.
  ALTER TABLE public.tasks ADD COLUMN number integer;

  -- Adding the identity directly would number rows in physical order. Soft-deleted rows count.
  ALTER TABLE public.tasks DISABLE TRIGGER update_tasks_updated_at;
  UPDATE public.tasks t SET number = o.n
    FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM public.tasks) o
   WHERE o.id = t.id;
  ALTER TABLE public.tasks ENABLE TRIGGER update_tasks_updated_at;

  ALTER TABLE public.tasks ALTER COLUMN number SET NOT NULL;  -- required before ADD GENERATED
  ALTER TABLE public.tasks ALTER COLUMN number ADD GENERATED ALWAYS AS IDENTITY;
  ALTER TABLE public.tasks ADD CONSTRAINT tasks_number_key UNIQUE (number);
  -- Empty table: is_called = false, so the first task gets 1 (setval(0) would be an error).
  PERFORM setval(pg_get_serial_sequence('public.tasks', 'number'),
                 coalesce(max(number), 1), max(number) IS NOT NULL) FROM public.tasks;
END
$$;

REVOKE ALL ON SEQUENCE public.tasks_number_seq FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
