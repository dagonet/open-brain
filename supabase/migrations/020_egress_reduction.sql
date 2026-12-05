-- Migration 020: two server-side helpers that keep bytes out of the API responses (egress).
--
-- The hosted Supabase Free plan allows 5 GB egress a month; a 30 s poller of the
-- tasks-feed edge function plus embedding vectors travelling through PostgREST used
-- far more. Both functions below move work into the database so only a short answer
-- leaves it.
--
-- 1. public.tasks_feed_fingerprint() RETURNS text
--    md5 over the count and the (id, updated_at) pairs, ordered by id, of the rows the
--    tasks-feed function returns: deleted_at IS NULL AND status <> 'cancelled' (the
--    FULL set, not only the 2000 rows the feed caps at). The edge function uses it as
--    its ETag and answers 304 on a match without reading the task list. updated_at is
--    maintained by the update_tasks_updated_at trigger (migration 013), so any edit,
--    cancel or soft delete of a returned task, and any new task, changes the value.
--    updated_at enters the hash as epoch seconds (numeric, microsecond precision) so the
--    value does not depend on the session's DateStyle or time zone.
--
-- 2. public.match_thoughts_for_thought(p_thought_id, match_count) RETURNS TABLE (...)
--    The nearest neighbours of a stored thought, with the same filters, columns and
--    order as match_thoughts(vector, 9, NULL, NULL, NULL, NULL), but the query vector
--    is read from the thought's own embedding inside the database. detect-contradictions
--    used to select the embedding of up to 200 candidates and send each one back through
--    match_thoughts (about 30 KB per candidate over the wire); now neither vector leaves
--    the database. The thought itself is part of the result (similarity 1), as with
--    match_thoughts; the caller skips it. An id that does not exist, or whose embedding
--    is NULL, returns zero rows.
--
-- Security (as 016 to 019): SECURITY INVOKER (no RLS bypass needed, service_role has the
-- table privileges), search_path pinned (the vector operator lives in `extensions` on
-- Supabase, so the second function pins public, extensions, pg_temp as 018 does for
-- match_thoughts; the first needs nothing and uses ''). EXECUTE is revoked from PUBLIC,
-- anon and authenticated (Supabase's default privileges grant it to them) and granted to
-- service_role only.
--
-- Idempotent: CREATE OR REPLACE / REVOKE / GRANT can be re-run.
-- Apply this migration BEFORE deploying the tasks-feed and detect-contradictions
-- functions (docs/upgrading.md). tasks-feed degrades to a body-hash ETag while the
-- function is missing; detect-contradictions reports an error per candidate.
--
-- Rollback, in this order:
--   1. Redeploy detect-contradictions from before this migration FIRST: the new one
--      calls match_thoughts_for_thought and fails per candidate without it.
--   2. DROP FUNCTION public.tasks_feed_fingerprint();
--      DROP FUNCTION public.match_thoughts_for_thought(uuid, int);
--   tasks-feed needs no redeploy: it falls back to a body-hash ETag.

CREATE OR REPLACE FUNCTION public.tasks_feed_fingerprint()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT md5(
    count(*)::text || ':' ||
    coalesce(
      string_agg(t.id::text || '@' || extract(epoch FROM t.updated_at)::text, ',' ORDER BY t.id),
      ''
    )
  )
  FROM public.tasks t
  WHERE t.deleted_at IS NULL
    AND t.status <> 'cancelled';
$$;

REVOKE EXECUTE ON FUNCTION public.tasks_feed_fingerprint() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tasks_feed_fingerprint() TO service_role;

CREATE OR REPLACE FUNCTION public.match_thoughts_for_thought(
  p_thought_id uuid,
  match_count int DEFAULT 9
)
RETURNS TABLE (
  id uuid,
  raw_text text,
  thought_type text,
  people text[],
  topics text[],
  action_items text[],
  action_items_resolved boolean,
  source text,
  processing_status text,
  metadata jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  similarity float
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_embedding vector(1536);
BEGIN
  SELECT s.embedding INTO v_embedding
    FROM public.thoughts s
   WHERE s.id = p_thought_id;

  IF v_embedding IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    t.id, t.raw_text, t.thought_type, t.people, t.topics,
    t.action_items, t.action_items_resolved, t.source,
    t.processing_status, t.metadata, t.created_at, t.updated_at,
    1 - (t.embedding <=> v_embedding) AS similarity
  FROM public.thoughts t
  WHERE t.deleted_at IS NULL
    AND t.embedding IS NOT NULL
  ORDER BY t.embedding <=> v_embedding
  LIMIT match_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.match_thoughts_for_thought(uuid, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_thoughts_for_thought(uuid, int) TO service_role;
