# Short task numbers (T-12) — design

Issue #139. Approved by the user on 2026-12-26.

## Intent
Commits, pull requests and people need a short name for a task. The claude-code-toolkit will use open-brain as a project backlog and name tasks by this number.

## Goals
- Every task has a number that is unique across all projects, rises, and is never reused. Existing tasks get one too.
- `task_create`, `task_get`, `task_list` (full and compact rows) and `task_update` (full and compact echo) return it as `number` (integer).
- `task_get`, `task_update` and `brain task set` accept a UUID, `12` or `T-12`. `#12` is rejected.
- `brain task list` shows it as `T-12`; `--json` has `number`.

## Non-goals
Per-project numbers, renumbering, a web page, and the `tasks-feed` edge function (unchanged: no function deploy, no ETag bump).

## Approaches
1. **Number column on `tasks`, assigned by the database (chosen).** Unique and rising by construction.
2. Per-project counters. Ruled out by the request.
3. Shortened UUID prefixes. Not rising, can collide.

## How
- Migration 021 adds `tasks.number`: identity column plus an explicit UNIQUE constraint. Existing rows (soft-deleted included) are numbered by `created_at, id`; the sequence continues after the highest. Works on an empty table. The backfill must not change `updated_at` (`update_tasks_updated_at` trigger).
- Clients resolve a number to the UUID, then use the existing paths. The `task_apply_update` signature is unchanged; it returns `SETOF tasks`, so its rows gain the column.
- Against a database without migration 021, a call that needs the `number` column (number lookup, compact `task_list`, `brain task list`) says to apply it (same style as the 019 message in `brain task set`), not a raw column error. Calls that do not read the column (create, full rows, by UUID) still succeed, without `number`.
- Old clients keep working against the new database.

## Rollout
The user applies migration 021 to the hosted database first, then both machines update the MCP server and CLI. `docs/mcp.md`, `docs/upgrading.md`, changelogs and versions are updated; a release follows, and the toolkit session is told.

## Left to the builder
Where the number parsing helper lives, table column layout, test structure.
