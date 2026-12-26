# Short task numbers (T-12) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every task has a short, permanent number that the MCP tools and the CLI return and accept.

**Architecture:** Migration 021 adds `tasks.number`, an identity column the database assigns. The MCP server and the CLI turn a number into the task's UUID with one read, then use the paths they have today; UUID calls make no extra request. `task_apply_update` and `tasks-feed` are not touched.

**Tech Stack:** PostgreSQL 15 (Supabase), pgTAP, TypeScript, zod 4, vitest.

**Spec:** `docs/plans/2026-12-26-task-numbers-design.md` (issue #139)

## Global Constraints

- **Supabase is LOCAL ONLY.** Never run `supabase link`, `db push`, `functions deploy` or `secrets`, and never pass `--linked`, `--remote`, `--project-ref` or `--db-url`. The user applies 021 to the hosted database. No Docker on the machine: stop and report, do not use another database. Follow `CONTRIBUTING.md`, "Testing against a local stack", with one exception: run from the working tree with the repo's own `project_id`, because the files are not committed yet when they are tested.
- The repo is public: no keys, project refs, home paths, email addresses or real task titles in code, tests, docs or commits.
- Accepted ids: a UUID, `12`, `T-12`. Number form, both packages: `/^(?:T-)?([1-9]\d{0,8})$/` (upper-case `T`, no leading zero, at most 9 digits so it always fits `integer`). `#12` is rejected.
- Numbers are unique across projects: a lookup never filters by project.
- `number` is an integer and comes directly after `id` in every compact JSON shape. Text output shows `T-12`.
- Missing migration, same text in both packages: ``Task numbers need database migration 021 (tasks.number): run `supabase db push --remote` (link the checkout first), see docs/upgrading.md``, then the raw message in parentheses.
- That message appears only when a call reads the `number` column. A call that works without the column (create, full rows, anything by UUID) keeps working and has no `number`. Never report a finished write as an error.
- `supabase/functions/` and the signature of `task_apply_update` stay unchanged.
- Gate before each commit: `cct-gate`. It does not run pgTAP.

## Review Focus

1. A caller copies `number` from `task_list` and sends JSON `12`, not `"12"`: it works (Task 2).
2. An update by UUID on a database without 021: the write succeeds and is reported as success; the CLI line has an empty first field, never `T-undefined` (Tasks 2, 3).
3. Typos (`#12`, `t-12`, `T12`, `T-0`, `T-012`, ten digits): a clear error before any request, never a lookup of another task (Tasks 2, 3).
4. The number of a cancelled task: "not found", and no write is sent (Tasks 2, 3).
5. The migration runs twice after the newest task was hard-deleted: the freed number is not given out again (Task 1).

---

### Task 1: Database

**Files:**
- Create: `supabase/migrations/021_task_numbers.sql`
- Create: `supabase/tests/task_numbers.test.sql`

**Interfaces:**
- Produces: `public.tasks.number integer NOT NULL GENERATED ALWAYS AS IDENTITY`, constraint `tasks_number_key`, sequence `public.tasks_number_seq`; the real PostgREST error body for the missing column (Step 6), which Tasks 2 and 3 use in their tests.

**Decisions:**
- `GENERATED ALWAYS`: no client can set or change a number. `pg_dump` handles it (COPY, or `OVERRIDING SYSTEM VALUE` for INSERTs, plus `setval`), so backups restore with their numbers.
- An identity insert does not check sequence privileges, so `service_role` needs no grant. Supabase's default privileges give `authenticated` the new sequence; revoke that (note at the end of migration 018). RLS policies and table grants cover the new column; no view reads `tasks`.

- [ ] **Step 1: Write the failing pgTAP test** in the style of `task_apply_update.test.sql` (`BEGIN; SELECT plan(n); ... ROLLBACK;`). The sequence survives rollbacks, so compare numbers, never assert an absolute one. Assertions:
  - `col_type_is` integer, `col_not_null`, `col_is_unique` on `number`; `attidentity` is `'a'`
  - two single-row inserts: the second number is greater than the first
  - hard-delete the row with the highest number, insert again: the new number is greater than the deleted one
  - `throws_ok(..., '428C9', NULL, ...)` for an insert with `number` 5 and for `UPDATE ... SET number = 5`
  - `REVOKE ALL ON SEQUENCE public.tasks_number_seq FROM service_role`, `SET LOCAL ROLE service_role`, a plain insert, `RESET ROLE`: the row has a number (call pgTAP functions only after the reset)
  - `task_apply_update(id, p_note => 'x')` returns the row's `number`; `p_status => 'cancelled'` leaves it unchanged; `p_patch => '{"number":5}'` raises `P0001`
  - trigger `update_tasks_updated_at` is enabled (`tgenabled = 'O'`)
  - `has_sequence_privilege` for `USAGE, SELECT, UPDATE` on the sequence is false for `anon` and `authenticated`

- [ ] **Step 2: Run it, expect failure**

Run: `supabase start && supabase test db`
Expected: `task_numbers.test.sql` fails (`number` does not exist), the other two files pass.

- [ ] **Step 3: Write the migration.** Header in the 019/020 style: what, why, security, "Idempotent", "Apply BEFORE rebuilding the MCP server and CLI", and the rollback `ALTER TABLE public.tasks DROP COLUMN number;` with a warning that applying 021 again may number tasks differently from what commits and pull requests already say. No `BEGIN`/`COMMIT`; only `$$` quoting (gate lint). The order matters, so the body is fixed:

```sql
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
```

- [ ] **Step 4: Apply and run the tests**

```bash
DB=supabase_db_$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml)
supabase db reset --yes
docker exec -i $DB psql -U postgres -c "SELECT last_value, is_called FROM public.tasks_number_seq"
supabase test db
```
Expected: `1 | f` (021 on an empty table; check it before `test db`, which advances the sequence), then all three test files pass.

- [ ] **Step 5: Prove the backfill.** pgTAP and CI only see 021 on an empty table, so run the real file over old rows in one rolled-back transaction. Put these three files in the scratch directory (not in the repo).

`pre.sql`:
```sql
BEGIN;
DELETE FROM public.tasks;
ALTER TABLE public.tasks DROP COLUMN number;
INSERT INTO public.tasks (id, title, created_at, updated_at, deleted_at) VALUES
  ('00000000-0000-4000-8000-000000000003', 'newest',  '2020-03-01Z', '2020-03-02Z', NULL),
  ('00000000-0000-4000-8000-000000000002', 'tie b',   '2020-01-01Z', '2020-01-05Z', NULL),
  ('00000000-0000-4000-8000-000000000001', 'tie a',   '2020-01-01Z', '2020-01-06Z', NULL),
  ('00000000-0000-4000-8000-000000000004', 'deleted', '2020-02-01Z', '2020-02-02Z', '2020-02-02Z');
CREATE TEMP TABLE snap AS SELECT id, updated_at FROM public.tasks;
```
`mid.sql`:
```sql
DO $$ BEGIN
  ASSERT (SELECT array_agg(title || number ORDER BY number) FROM public.tasks)
         = ARRAY['tie a1', 'tie b2', 'deleted3', 'newest4'], 'backfill order';
  ASSERT NOT EXISTS (SELECT 1 FROM snap s JOIN public.tasks t USING (id)
                      WHERE t.updated_at <> s.updated_at), 'updated_at moved';
END $$;
DELETE FROM public.tasks WHERE number = 4;
```
`post.sql`:
```sql
INSERT INTO public.tasks (title) VALUES ('after') RETURNING number;
DO $$ BEGIN
  ASSERT (SELECT number FROM public.tasks WHERE title = 'after') = 5, 'number 4 was reused';
END $$;
ROLLBACK;
```

Run (from the repo root, `S` is the scratch directory, `DB` as in Step 4):
```bash
M=supabase/migrations/021_task_numbers.sql
cat $S/pre.sql $M $S/mid.sql $M $S/post.sql | docker exec -i $DB psql -U postgres -v ON_ERROR_STOP=1
docker exec $DB pg_dump -U postgres --data-only --inserts -t public.tasks | grep -E 'OVERRIDING|setval'
```
Expected: no assertion error, `number` 5, final `ROLLBACK`. For the dump, insert one local task first; it shows `OVERRIDING SYSTEM VALUE` and a `setval` line. Paste both outputs in the report.

- [ ] **Step 6: Record the real missing-column error**, then restore the local database.

```bash
docker exec -i $DB psql -U postgres -c "ALTER TABLE public.tasks DROP COLUMN number"
eval "$(supabase status -o env)"
curl -s "$API_URL/rest/v1/tasks?select=id&number=eq.1" -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY"
supabase db reset --yes
```
Expected: code `42703`, message `column tasks.number does not exist`. If it differs, report the body: Tasks 2 and 3 must match the real one.

- [ ] **Step 7: Gate and commit**: `feat: number tasks in the database (migration 021, #139)`

---

### Task 2: MCP server

**Files:**
- Create: `mcp-server/src/tools/task-ref.ts`, `mcp-server/src/tools/__tests__/task-ref.test.ts`
- Modify: `mcp-server/src/tools/task-shape.ts` (`compactRow`), `task-get.ts`, `task-update.ts` (`compactEcho`, `taskUpdate`, schema, description), `task-list.ts` (`COMPACT_COLUMNS`, error mapping, description), `task-create.ts` (description only), `mcp-server/src/instructions.ts` (TASKS block)
- Test: `task-compact.test.ts`, `task-create.test.ts`, `helpers.ts` (mock error type gains `code?: string`), `mcp-server/src/__tests__/server.smoke.test.ts`, `mcp-server/src/__tests__/instructions.test.ts`

**Interfaces:**
- Consumes: column `tasks.number`; the error body from Task 1, Step 6.
- Produces, in `task-ref.ts`:

```ts
export const MIGRATION_021_MISSING: string; // text in Global Constraints
export const taskIdSchema: z.ZodTypeAny; // z.guid() | number-form string | integer 1..999999999
/** The message for a failed read; names migration 021 when the number column is missing. */
export function taskReadError(error: { code?: string; message: string }): string;
/** Number form: one read (number, not deleted). Anything else: returned as is, no query. */
export function resolveTaskId(
  supabase: SupabaseClient,
  ref: string | number,
): Promise<{ id: string } | { error: string }>;
```

`id` in `TaskGetParams` and `TaskUpdateParams` becomes `string | number`. No zod `.transform()`: the published JSON Schema must stay plain; parsing happens in `resolveTaskId`.

- [ ] **Step 1: Write the failing tests**

`task-ref.test.ts`:
```ts
it.each([12, '12', 'T-12'])('%s resolves by number, not deleted, any project', async (ref) => {
  mock.resolvesWith({ id: UUID });
  expect(await resolveTaskId(mock.client, ref)).toEqual({ id: UUID });
  expect(m.select).toHaveBeenCalledExactlyOnceWith('id');
  expect(m.eq.mock.calls).toEqual([['number', 12]]);
  expect(m.is).toHaveBeenCalledExactlyOnceWith('deleted_at', null);
});
it('a UUID makes no query');            // {id: UUID}, from() not called
it('an unknown number is not found');   // resolvesWith(null) -> {error: 'not found'}
it('a missing column names migration 021');
  // 42703 "column tasks.number does not exist": contains 'migration 021', 'docs/upgrading.md' and the raw message
it('other errors keep their message');  // 'boom'; 42703 'column tasks.foo does not exist'
it.each([UUID, 'a0000000-0000-0000-0000-000000000001', '12', 'T-12', 12])('schema accepts %s');
it.each(['#12', 't-12', 'T12', 'T-0', 'T-012', '0', ' T-12', '1234567890', '', 0, -1, 1.5])('schema rejects %s');
it("the schema error for '#12' names the accepted forms"); // message contains 'UUID' and 'T-12'
```

`task-compact.test.ts` (give the `row()` fixture `number: 12`):
- `task_list` compact: select is `'id,number,title,status,priority,created_at,updated_at,plan:metadata->plan'`; the row has `number`; a 42703 error on `number` gives the 021 message
- `task_get`: compact keys start `['id', 'number', 'title', ...]`; `{id: 'T-12'}` reads by number, then `eq('id', UUID)` and returns the row; unknown number gives `{error: 'not found'}`; a UUID on a row without `number` returns that row, no error
- `task_update`: `{id: 'T-12', note: 'n'}` calls the rpc with `p_id: UUID`; unknown number gives `not found` and no rpc; `metadata` plus `metadata_merge` with `T-12` is refused before any query; compact echo is `{id, number, status, priority, updated_at, history_len}` in that order; a returned row without `number` is still a success

`task-create.test.ts`: the answer carries `number` from the row, and the insert payload has no `number` key.
`server.smoke.test.ts`: `task_get` called through the client with `12` and with `'T-12'` reaches the handler (spy) with that value.
`instructions.test.ts`: the TASKS block contains `T-12`.

- [ ] **Step 2: Run, expect failure**: `cd mcp-server && npx vitest run`

- [ ] **Step 3: Implement.** In `taskUpdate` the order is: `metadata`/`metadata_merge` check, `resolveTaskId`, blank-title read, rpc. Recognise the missing column by the message (`column ... number ... does not exist`). Descriptions and instructions say: every task has a `number`, unique across all projects and never reused; written `T-12`; `task_get` and `task_update` take a UUID, `12` or `T-12` as `id`, not `#12`. Add `number` wherever a text lists the compact row or echo fields.

- [ ] **Step 4: Run, expect pass**: `cd mcp-server && npx tsc --noEmit && npx vitest run`. Existing UUID baselines (one query, no `from()` on update) pass without edits other than the added `number` field.

- [ ] **Step 5: Gate and commit**: `feat: MCP task tools return and accept task numbers (#139)`

---

### Task 3: CLI, docs, versions

**Files:**
- Create: `cli/src/task-id.ts`
- Modify: `cli/src/task-list.ts`, `cli/src/task-set.ts`, `cli/src/brain.ts` (`taskListCommand`, `taskSetCommand`, `printUsage`)
- Test: `cli/src/__tests__/task-list.test.ts`, `task-set.test.ts`, `entrypoint.test.ts:46` (`1.5.0`)
- Versions: `mcp-server` 0.11.0, `cli` 1.5.0 (`npm version <v> --no-git-tag-version` in each directory; updates `package.json` and both places in the lockfile)
- Docs: `CHANGELOG.md`, `docs/{cli,mcp,upgrading,architecture,install,dashboard,troubleshooting}.md`

**Interfaces:**
- Consumes: column `tasks.number`; the error body from Task 1, Step 6. The CLI cannot import from the MCP server.
- Produces, in `cli/src/task-id.ts` (pure, no I/O):

```ts
export const MIGRATION_021_MISSING: string; // text in Global Constraints
export function parseTaskNumber(raw: string): number | null;
export function formatTaskNumber(n: number | null | undefined): string; // 'T-12', '' when absent
export function buildTaskIdPath(n: number): string; // 'tasks?select=id&number=eq.12&deleted_at=is.null'
export function isMissingNumberColumn(data: unknown): boolean;
```

`TaskSetOptions` gains `number?: number`; `id` keeps the text as typed. `TaskListRow`, `CompactTask`, `TaskSetRow` and `TaskSetEcho` gain `number?: number` (absent on a database without 021).

**Decision:** `T-12` is the first text column and the six current columns follow in their order. `cut -f1` still yields something `task set` accepts; the other columns move by one. `--json` is the stable form for scripts.

- [ ] **Step 1: Write the failing tests** (rows in the fixtures get `number: 12`)

`task-list.test.ts`:
- select is `'id,number,title,status,priority,created_at,updated_at,plan:metadata->plan'`
- a line is `['T-12', ID, 'open', '2', '2026-10-17', 'yes', 'Write the thing'].join('\t')`; lines have 7 fields; the title is field 7
- `--json` keys start `['id', 'number', 'title', ...]` with `number: 12`
- a 400 with the 42703 body exits 1, stderr has `migration 021` and `docs/upgrading.md`, stdout is empty
- `--count` still selects only `id`

`task-set.test.ts`:
- parse: `'12'` and `'T-12'` give `number: 12` and `id` as typed; a UUID gives no `number`
- parse errors matching `/<id> must be a UUID .* or a task number \(12 or T-12\)/`: `#12`, `t-12`, `T12`, `T-0`, `T-012`, `1234567890`. The existing "id too short" case uses `1234`, now valid: change it to `1234abcd`
- `run('T-12', '--status', 'done')`: first fetch is a GET of `buildTaskIdPath(12)` with the service key, second the RPC POST with `p_id: ID`; a UUID still makes exactly one fetch
- GET answers `[]`: exit 1, `Task not found: T-12`, no POST
- GET answers the 42703 body: exit 1, `migration 021`, no POST, key not printed
- GET answers 200 with a non-array: the existing "unexpected response" error, no POST
- output line starts `T-12\t`; `--json` is `{id, number, status, priority, updated_at, history_len}`
- UUID call, returned row without `number`: exit 0, the line starts with an empty first field, `undefined` is not printed

- [ ] **Step 2: Run, expect failure**: `cd cli && npx vitest run`

- [ ] **Step 3: Implement**, including the usage text: `brain task set <id>` with "`<id>` is a UUID, 12 or T-12", the new first column, `number` in both `--json` lists, "Needs migration 021 for numbers".

- [ ] **Step 4: Run, expect pass**: `cd cli && npx tsc --noEmit && npx vitest run`

- [ ] **Step 5: Bump the versions and update the docs**
  - `CHANGELOG.md`, under `[Unreleased]` (the release step sets the version heading and date). Added: migration 021, `number` in the MCP tools and CLI, accepted id forms. Changed: the `brain task list` / `task set` text output has a new first column, so scripts that split on tabs shift by one.
  - `docs/upgrading.md`: a section "Unreleased: short task numbers (migration 021)" with the order: pull; `supabase db push --remote` first (also applies 020 if it is still pending); rebuild MCP server and CLI on each machine; reconnect with `/mcp`. State that old clients keep working, no function deploy is needed, what an unmigrated database answers, and the rollback with its renumbering warning. Also: a data-only backup from before 021 has no numbers, so restore it before applying 021.
  - `docs/mcp.md`: prerequisites 001 to 021, the four task rows, a `0.11.0` version row. `docs/cli.md`: version 1.5.0, columns, `--json` fields, `<id>`, a `T-12` example, and that an unquoted `#12` is a shell comment. State in both that numbers can have gaps.
  - `docs/architecture.md`: "016 to 021 are idempotent" and a 021 row. `docs/install.md:48,243` and `docs/dashboard.md:12`: 021. `docs/troubleshooting.md`: an entry and index line for the 021 message, like the 019 one.
  - Check: `grep -rnE '001 (to|-) ?020|001-020|016 to 020' docs --include=*.md --exclude-dir=plans` prints nothing.

- [ ] **Step 6: Try it on the local stack** with the built CLI (`npm run build --prefix cli`, `BRAIN_API_URL=http://127.0.0.1:54321`, `BRAIN_SERVICE_KEY` from `supabase status`): insert a task with psql; `node cli/dist/brain.js task list`; `task set T-<n> --note x --json`; `task set '#1' --note x`. Then drop the column as in Task 1, Step 6: `task list` names migration 021, and `task set <uuid> --note y` still succeeds. Restore with `supabase db reset --yes`, run `supabase test db`, finish with `supabase stop --no-backup`. Paste the outputs in the report.

- [ ] **Step 7: Gate and commit**: `feat: task numbers in the CLI, docs and versions (#139)`
