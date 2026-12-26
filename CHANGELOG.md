# Changelog

All notable changes to Open Brain are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Migration 021: `tasks.number`, a short task number the database assigns. It is unique across all projects, rises and is never reused (there can be gaps); existing tasks, soft-deleted ones included, are numbered by `created_at`. Apply it before rebuilding the MCP server and CLI (see `docs/upgrading.md`). Component versions: `mcp-server` 0.11.0, `cli` 1.5.0.
- The MCP task tools and `brain task list` / `brain task set` return the number (`number` in JSON, `T-12` in `task list` text). `task_get`, `task_update` and `brain task set` accept a UUID, `12` or `T-12` as the id (not `#12`).
- Migration 020: `tasks_feed_fingerprint()` (an md5 over id and `updated_at` of the tasks `tasks-feed` serves) and `match_thoughts_for_thought(p_thought_id, match_count)` (nearest neighbours of a stored thought, read inside the database), both `SECURITY INVOKER`, `service_role` only. Apply it before deploying (see `docs/upgrading.md`).
- `tasks-feed` conditional GET: every `200` has a strong `ETag` over the full filtered set, and a matching `If-None-Match` (exact tag, list, `*`, or `W/` weak form) gets `304` with an empty body, before the task list is read. Without migration 020 the tag is a SHA-256 of the body (logged once per call). Contract in `docs/edge-functions.md#tasks-feed`.

### Security

- Dependency updates (lockfiles only; `npm audit` now reports 0 vulnerabilities in mcp-server, cli and web): `cross-spawn` 7.0.6 to 7.1.2 (critical), `ws` 8.21.3 to 8.23.1 (high), `minimatch` 11.0.8 to 11.0.10 (low, dev only), and `next` 16.4.1 to 16.5.0 in web (moderate).
- Dependency updates (lockfiles only; `npm audit` reports 0 vulnerabilities in mcp-server, cli and web): `vite` 8.3.4 to 8.4.4 (critical, dev server remote code execution, dev only via vitest) in all three packages, and the nested `semver` 6.3.1 to 6.3.2 (moderate, ReDoS) in web.

### Changed

- The text output of `brain task list` and `brain task set` has a new first column, the task number (`T-12`; empty on a database without migration 021). Scripts that split the line on tabs must shift by one column; `--json` is the stable form for scripts.
- Graph view (#131): the force-sim no longer builds its graph in an effect or reads refs during render, so the React Compiler lint rules pass without an override. The graph is built purely during render and the simulation clones it into a ref; start positions are deterministic instead of random, so the start layout is the same on every visit as long as the data is unchanged, and the "Loading graph..." state is gone. A view now also follows changed inputs while it is mounted; before, the old nodes stayed on screen and one more physics loop kept running (a latent bug, since nothing in the app refreshes /graph in place today).
- Lint toolchain: `cli` and `mcp-server` move to ESLint 10 (`eslint` ^10.16.0, `@eslint/js` ^10.0.1, `typescript-eslint` ^8.74.0). `web` stays on ESLint 9 because `eslint-config-next`'s plugins (`eslint-plugin-react`, `-import`, `-jsx-a11y`) do not yet declare ESLint 10 support. ESLint 10 needs Node ^20.19, ^22.13 or >=24 for linting. One dead initial assignment in a `cli` test was removed (new `no-useless-assignment` rule).
- Lint toolchain: `web` moves to `eslint-config-next` 16 with its native flat config (`FlatCompat` and `@eslint/eslintrc` removed), still on ESLint 9. The new React Compiler rules `react-hooks/refs` and `react-hooks/set-state-in-effect` are enforced as errors everywhere, including the graph view (see #131 above).
- Egress: the thought `embedding` vector (about 15 to 20 KB of JSON per row) is no longer returned to clients. MCP `thoughts_recent`, the dashboard list page and `process-thought` (the idempotency lookup and the insert behind `capture-thought` and `slack-webhook`, so the `capture-thought` response too) select named columns instead of `*`; `thought` in the `capture-thought` response simply has no `embedding` key. `detect-contradictions` no longer selects candidate embeddings or sends them back through `match_thoughts`: it calls `match_thoughts_for_thought` with the thought id (needs migration 020), so the "re-embed on a bad vector" fallback is gone.

## [0.10.0] - 2026-11-14

Component versions: `mcp-server` 0.10.0, `cli` 1.4.0, `web` 1.0.1 (the components are
versioned independently; the release number follows the MCP server). Migration 019.

**Upgrading from 0.9:** apply migration 019 first, then rebuild the MCP server (needs
Node 22+) and the CLI. Follow [`docs/upgrading.md`](docs/upgrading.md).

### Added

- pgTAP tests for the SQL function `task_apply_update()` (`supabase/tests/`, run with `supabase test db`) and a CI job, "Database (pgTAP)", that runs them.
- MCP `task_list`, `task_get` and `task_update` take optional parameters for small answers: `task_list` `compact`, `statuses`, `stale_days`, `priority_missing` and `sort`; `task_get` `compact` and `description_chars`; `task_update` `echo: "compact"` and `metadata_merge` (shallow merge, `null` deletes a key). Calls without them behave as before. The plan convention is `metadata.plan = {owner, goal, next_step, done_check}`.
- MCP compact task rows (`task_list` and `task_get` with `compact`) gain `plan_shape` after `planned`: `object`, `text` (older tasks with a plain-text `metadata.plan`; never `planned`), `none` or `other`. The `task_update` description warns that `metadata_merge` replaces `metadata.plan` whole, so text must be copied to `plan_text` in the same call. Writes and non-compact answers are unchanged.
- CLI `brain task list [--project P] [--status a,b,c] [--stale-days N] [--priority-missing] [--sort created|priority] [--limit N] [--count] [--json]`: a read-only listing (GET requests only) with the filters of the MCP `task_list` tool, one tab-separated line per task (id, status, priority, updated date, planned, title), `--json` compact rows (with `plan_shape` after `planned`, as in MCP) and `--count` for just the number (from `Prefer: count=exact`, not capped by `--limit`). `--project` falls back to `OPEN_BRAIN_DEFAULT_PROJECT`. Meant for hooks that count stale or unplanned tasks without MCP.
- CLI `brain task set <id> [--status S] [--priority N] [--note TEXT] [--json]`: the write companion of `task list`. It calls the database function `task_apply_update` through PostgREST RPC with the service key, the function MCP `task_update` uses, so each call is one atomic, row-locked write with the same rules (a status change appends a history entry with the note, a note alone appends a note-only entry, `cancelled` sets `deleted_at`, a call with no priority, no note and an unchanged status writes nothing; `--priority` always writes and moves `updated_at`, even to the same value, which matters for `task list --stale-days`). `--status` is `open`, `in_progress`, `blocked`, `done` or `cancelled`, `--priority` an integer 1 to 5, `--note` a non-blank string; at least one is required and none can be repeated. A note that starts with `--` is written `--note=<text>`. There is no way to clear a field and no title, description or metadata flag. Output is one `task list` style line, or with `--json` `{id, status, priority, updated_at, history_len}`. An unknown, deleted or cancelled id prints `Task not found` and exits 1. **Needs migration 019** (see `docs/upgrading.md`); without it the command says so and exits 1.

### Changed

- **Breaking requirement:** the MCP server now needs Node 22 or later (`openai` 7); `mcp-server/package.json` declares `engines.node >=22`. CI already runs Node 22.
- CLI: `task` is now a reserved first word, like `import`, `wiki` and `audit`. `brain "task force meeting"` (one argument) and `brain -- task` still capture; an unquoted `brain task ...` runs the `task` command: `list` and `set` are its subcommands, `--help` prints usage, and any other second word, or none, fails with `unknown task subcommand`. `docs/cli.md` lists the reserved words.
- MCP `task_update`: a `note` sent without a status change, or with the same status, is now appended to `status_history` as `{status, at, note, kind: "note"}`. It was dropped before. A call with no field changes, an unchanged status and no note writes nothing and returns the current row (a field patch always writes, even to the same value, and moves updated_at). A blank note on that path is ignored.
- MCP `task_update` writes atomically through the SQL function `task_apply_update()` (migration 019). It locks the task row and applies the status entry, note entry, cancel and `metadata_merge` to the latest version. **Apply migration 019 before rebuilding the MCP server**: a new server on a database without it answers `task_update` with an error that names migration 019 (there is no fallback). Answers are unchanged. See `docs/upgrading.md` (#115).
- Docs: the `.mcp.json` examples map the server's keys from Open Brain-specific variables (`${OPEN_BRAIN_SUPABASE_URL}`, `${OPEN_BRAIN_SERVICE_ROLE_KEY}`, `${OPEN_BRAIN_OPENAI_API_KEY}`) instead of literal placeholders, with a warning that a project `.mcp.json` is usually committed. The prefix keeps other projects from picking up the full-access key. `docs/install.md` notes `--yes` for non-interactive hosted changes, and the docs that name the email provider setting now say `[auth.email] enabled = true` (CLI 2.x reads `enable_signup`).
- `supabase/config.toml`: `[auth.email]` and `[auth.sms]` use `enabled` instead of the deprecated `enable_signup` (CLI 3.0 warns about the old name). The top-level `[auth] enable_signup = false` is unchanged.
- `.gitignore`: ignore `supabase/.branches/`, which CLI 3.0 `supabase start` creates.
- Edge functions pin `@supabase/supabase-js` to 2.49.4 everywhere; `capture-thought` and `slack-webhook` used an unpinned `@2` import (#92).

### Security

- Cleared every `npm audit` finding in `mcp-server`, `cli` and `web` (0 vulnerabilities). `mcp-server` moves to `zod` 4 (`^4.6.7`) and `openai` 7 (`^7.57.0`), and its declared `@modelcontextprotocol/sdk` range moves to `^1.32.1` (the version the lockfile already had); `npm audit fix` updates the transitive `@modelcontextprotocol/sdk` dependencies (body-parser, hono, @hono/node-server, qs, fast-uri). The dev-only `minimatch` finding behind `typescript-eslint` has no patched release inside typescript-estree's range, so each package overrides `@typescript-eslint/typescript-estree`'s `minimatch` to `^11.0.8`. The override is temporary, until typescript-eslint moves to minimatch 11. Tool names, parameters, defaults and answers are unchanged; the `tools/list` JSON Schema loses `additionalProperties: false` on the input object (unknown keys are still stripped), gains a UUID `pattern` (ids are checked with `z.guid()`, so the accepted ids are the same as before) and `propertyNames` on metadata objects, and `task_list.limit` gains a `maximum` of 2^53-1.
- `@hono/node-server` (a production dependency of the MCP SDK) moves from 1 to 2 with `npm audit fix`; the stdio transport is unaffected. The wording of InvalidParams error messages for bad tool arguments changed with zod 4; the error codes did not.

### Fixed

- MCP `task_update`: a status change racing a note or a `metadata_merge`, or two status changes at once, could drop a history entry or a merged key. The whole write is now one locked SQL function (closes #115).
- `detect-contradictions` answers 400 for a body that is invalid JSON or not a JSON object, instead of running a default audit (#102).
- `compile-wiki` answers 400 `Request body must be a JSON object` for a body that is not a JSON object; a `null` body used to end in a 500 (#105).
- `compile-wiki` and `detect-contradictions` answer 400 when a request body field has the wrong type, instead of passing it through (#106).
- Docs: hosted `supabase db push` lines in README.md and docs/ now say `db push --remote`, and the backup line says `db dump --remote`. On Supabase CLI 3.0 a bare `db push` or `db dump` targets the local database, so the old docs migrated, or dumped, the local DB and not the hosted one. `docs/install.md` and the README also note `--linked` for CLI 2.x, which has no `--remote`.

## [0.9.0] - 2026-10-17

Component versions: `mcp-server` 0.9.0, `cli` 1.3.0, `web` 1.0.0 (the components are
versioned independently; the release number follows the MCP server). Migrations 016, 017
and 018.

**Upgrading from 0.8:** this release changes who can call what. Read
[`docs/upgrading.md`](docs/upgrading.md) before deploying; it gives the steps in order.

### Breaking changes

- The anon key no longer reads or writes anything through PostgREST (migration 016). Local
  tools that read tables with the anon key must use the new `tasks-feed` function or the
  service-role key.
- `capture-thought`, `compile-wiki` and `detect-contradictions` return 401 unless the
  caller sends the legacy `service_role` JWT. `sb_secret_...` keys are rejected by the
  gateway.
- Every CLI command needs the service-role key (`BRAIN_SERVICE_KEY` or `service_key` in
  `~/.brain/config.json`), and the CLI has to be rebuilt.
- The dashboard needs `SUPABASE_SERVICE_ROLE_KEY` and `OWNER_USER_IDS` (server-only), and
  the signed-in account has to be listed in `public.owners`; otherwise the dashboard is
  empty and the refresh, reject and resolve actions are refused.
- `brain` rejects an unknown first argument that starts with `-`. Text that starts with a
  dash goes after `--`.
- `api_url` / `BRAIN_API_URL` is now the API base URL (`https://<ref>.supabase.co`). The
  `.env.example` default changed to match.
- Deploy functions by name. A bare `supabase functions deploy --no-verify-jwt` switches
  JWT verification off for every function.

### Security

- Anon lockdown (migration 016, #80). Policies for `anon` and `PUBLIC` are dropped, views
  and functions are closed to `anon`, EXECUTE is granted only where a caller needs it, and
  sign-ups are off in the local config. `docs/sql/verify-anon-lockdown.sql` lists the
  resulting privileges.
- `capture-thought` runs the shared service-role guard first; `verify_jwt` is pinned in
  `supabase/config.toml` (#80).
- `compile-wiki` and `detect-contradictions` accept only the service role (#76). The guard
  lives in `supabase/functions/_shared/auth.ts` and `run-nightly-jobs` uses it too (#90).
- The dashboard actions that use the service-role key are limited to the owner account
  through `OWNER_USER_IDS`, and fail closed when it is unset (#85).
- `supabase/config.toml` keeps public sign-up off (`[auth] enable_signup = false`) but leaves the email
  provider on (`[auth.email] enable_signup = true`), so password login works on the local stack.
- Owner scoping (migration 017, #91) and narrower grants (migration 018, #97): see
  Migrations.

### Migrations

All three are re-runnable.

- **016** `016_restrict_to_authenticated.sql`: anon lockdown, see Security. Verify with
  `docs/sql/verify-anon-lockdown.sql`.
- **017** `017_scope_authenticated_to_owner.sql`: adds `public.owners`. Every policy for
  `authenticated` now also requires the user to be listed there, and a restrictive policy
  per data table keeps it. The owner list is seeded when `auth.users` has exactly one row;
  with none or several, add your account yourself. `get_distinct_*()` switch to SECURITY
  INVOKER, and TRUNCATE, REFERENCES and TRIGGER are revoked from `authenticated`. Verify
  with `docs/sql/verify-owner-scope.sql`.
- **018** `018_narrow_grants_private_helper.sql`: see Changed below. Rollback steps are in
  the migration header.

### Added

- **`tasks-feed` edge function.** Read-only task list (JSON) for local tools that lost
  anon access to `tasks` with migration 016. Authenticated by the `TASKS_FEED_TOKEN`
  function secret (constant-time compare, fail closed when unset or shorter than 32
  characters) and deployed with `verify_jwt = false` in `supabase/config.toml`. Deno tests run in CI (#94). See [`docs/edge-functions.md`](docs/edge-functions.md#tasks-feed).
- MCP server smoke test that lists the tools and calls one over the SDK's in-memory
  transport with stubbed Supabase/OpenAI clients (no network, no keys).
- CI: the web job now runs `next build` with placeholder public Supabase variables.
- Deno handler tests for the shared service-role guard and the edge function handlers,
  run in CI (#90).
- **Documentation restructure.** `README.md` is now a short front page; setup, upgrading,
  security, CLI, MCP, dashboard, edge functions, configuration, operations, architecture
  and troubleshooting live under `docs/`. The sub-package READMEs point there. Old
  README sections moved. Two things were dropped on purpose: the step that pasted
  `match_thoughts.sql` into the SQL editor (migration 008 defines the function) and the
  `--supabase-url` flag (the CLI never accepted it).

### Changed

- **CLI: `api_url` / `BRAIN_API_URL` is now the API base URL** (#100). REST is derived as
  `<base>/rest/v1` and functions as `<base>/functions/v1/<name>`, so `brain wiki`,
  `brain audit` and `brain sync-vault` work against a local Supabase stack
  (`http://127.0.0.1:54321`), not only `https://<ref>.supabase.co`. Trailing slashes are
  ignored. The legacy capture URL form (`<base>/functions/v1/capture-thought`) is still
  supported. Any other path in the URL is now treated as a base prefix (for a reverse proxy).
  **Plain `http` to a non-loopback host is now refused**: only `localhost`, `127.0.0.1` and
  `[::1]` may use `http`, everything else must use `https`. An invalid or refused URL exits
  with an error before a request is sent; the message names the source (`BRAIN_API_URL` or
  `api_url` in `~/.brain/config.json`) and never prints the configured value, only
  `protocol//host` when refusing `http`. `brain import --dry-run` sends nothing and is not
  blocked by it.
- **CLI requests never follow redirects** (`redirect: 'error'`), so a redirect cannot
  forward the service key to another host.
- **Narrower database access for the dashboard role (migration 018).** `authenticated`
  loses INSERT, UPDATE and DELETE on the data tables and views and all access to `tasks`;
  it keeps SELECT where the dashboard reads, plus UPDATE of `contradictions.status` and
  `resolved_at` (the resolve button). `is_owner()` moves to `private.is_owner()`, a schema
  the REST API does not expose, and `public.is_owner()` is dropped. The ten remaining
  SECURITY DEFINER functions pin `search_path = public, extensions, pg_temp`.
  `docs/sql/verify-owner-scope.sql` and `verify-anon-lockdown.sql` cover all of it,
  including a check that neither `anon` nor `authenticated` can CREATE in `public`; the
  migration also revokes that privilege (a no-op on the default image, relevant for
  projects created on older ones). The grants are reset with `REVOKE ALL` before `GRANT SELECT`, so a privilege a later
  PostgreSQL adds (17 added MAINTAIN) cannot linger.
  Re-runnable; rollback steps are in the migration header.
- **`tasks-feed` order and truncation headers.** Tasks come back newest first
  (`updated_at` desc, then `id`), so the cut at the PostgREST row cap keeps the most
  recent ones. `X-Total-Count` and `X-Truncated` response headers report the exact
  match count and whether the list was cut; the body is unchanged (#95).
- **`slack-webhook` is pinned to `verify_jwt = false`** in `supabase/config.toml` (Slack
  cannot send a Supabase JWT). The request signature is now checked first, before the
  body is parsed and before the `url_verification` echo; unsigned callers get 405 or 401.
  Stricter validation of the request timestamp (digits only) before the replay-window
  check; requests always required a valid signature. Event processing is handed to
  `EdgeRuntime.waitUntil` when available, and the 500 response no longer echoes the error (#95).
- **MCP server reports its real version.** `serverInfo.version` was hardcoded to `0.7.0`
  while `mcp-server/package.json` said `0.8.0`; it is now read from `package.json`.
  Server construction moved into a side-effect-free `createServer()` in
  `mcp-server/src/server.ts`; the stdio entrypoint behaves as before.
- **`zod` is now a declared dependency of `mcp-server`** (`^3.25.76`, the copy the MCP SDK
  already resolves; the lockfile still holds a single deduped copy).
- CLI: failure messages say why a server call failed, `api_key` in the config is optional,
  and install with `npm install -g --install-links=false ./cli`; building the CLI needs
  Node 22.12 or newer (#81). When `fetch` fails, the underlying cause is printed too (for
  example a refused redirect).
- CLI: every command that reads or writes through PostgREST or calls a function (capture,
  import, sync-vault, wiki, audit) uses the service key (#80, #76).
- `docs/sql/verify-anon-lockdown.sql` returns one result set (#93).
- Dependencies: vitest 5 and `npm audit fix` in `mcp-server` and `web` (#83); web upgraded
  from Next.js 15 to 16 (#53, `eslint-config-next` stays on 15.5.x; `next build` warns that
  the `middleware` file convention is deprecated in favour of `proxy`); CI runs on
  Node 22.
- `supabase/config.toml`: the deprecated `[inbucket]` table is renamed `[local_smtp]`.
- Repository tooling: the project template was synced several times (for example #69, #88);
  the gate also typechecks and lints `web` (#47, #52), detects `node_modules` drift and no
  longer races a moving HEAD (#51, #52), and installs prettier and eslint (#40); CI has a
  format and lint job (#44); `web` has a vitest harness with unit tests (#54).
- CLI internals: the unused `deriveFunctionsBase` / `derivePostgrestUrl` exports and the
  duplicate `Config.api_url` were removed.
- CLI tests: `cli/vitest.config.ts` limits discovery to `src/`, so `npm test` no longer
  also runs the compiled copies in `cli/dist/__tests__` (the suite was counted twice).

### Fixed

- The CLI now starts when installed globally through npm's bin link on Linux/macOS (the entry-point check compared the file name and missed the `brain` symlink, so `brain` printed nothing).
- `brain sync-vault` no longer crashes on thoughts whose `topics`, `people` or `action_items` are NULL.
- **Near-duplicate hint restored.** `processThought()` returned `duplicateCandidate`
  instead of the declared `duplicate_candidate`, so `capture-thought`, the CLI and the MCP
  `thoughts_capture` tool never received it. Redeploy `capture-thought` to pick it up.
- The MCP server instructions text for the wiki and contradiction tools is corrected (it now says a
  contradiction that is open keeps both thoughts out of the wiki, and closing it brings them back).
- The Slack setup step no longer links to the nonexistent `docs/slack-setup.md` (the steps are now in [`docs/edge-functions.md`](docs/edge-functions.md), #95).
- **CLI: `brain --version` and `brain help` no longer get captured as thoughts** (#98).
  `brain --version` / `-V` print the version from `cli/package.json`; `brain help` (sole
  argument), `--help` and `-h` print usage on stdout and exit 0. If the first argument starts
  with `-` and is not known, it is an error (stderr with a hint, exit 1, nothing captured);
  text that starts with a dash is captured after `--`, e.g. `brain -- "-x is a flag"`.
- **CLI: `--help` / `-h` on subcommands no longer run them.** `brain sync-vault --help`
  used to treat `--help` as the vault path and export into a directory of that name, and
  `brain import --help` tried to read it as the file. `sync-vault`, `import`, `audit` and
  `wiki ...` now print usage and exit 0 (`wiki`: `--help`/`-h` in any position, so a
  `wiki reject --reason` of exactly `-h` prints help too); `sync-vault` and `import` reject
  an unknown dash-prefixed argument where a path goes (`./-name` still works), and
  `import --source/--delay/--project` without a value says "needs a value".

  Rebuild the CLI (`npm run build --prefix cli`) to pick these up. Wrappers that pass
  arbitrary text should call `brain -- "$TEXT"`.

## [0.8.0] - 2026-07-12

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [Karpathy's Wiki vs Open Brain](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Entity noise filter (migration 015).** A `is_code_path(text)` IMMUTABLE regex
  targeting trailing code-file extensions (`.ts`/`.js`/`.py`/`.md`/`.json`/…) —
  deliberately NOT bare `/`, so `a/b testing` and `actions/upload-artifact` survive —
  plus a hardcoded 14-token generic-token stoplist
  (npm/docker/eslint/ci/git/github/bash/vitest/prettier/node/typescript/javascript/
  python/sql). Applied in the `entity_nodes` WHERE clause and inside the `entity_edges`
  normalize CTE. Live result: entity_nodes ~1,269 → ~1,141 (~128 low-value entities
  filtered); the 3 RPCs inherit cleaner data with no signature change.
  `entity_descriptions` is untouched (data never destroyed, only filtered from views).
  (WS1)
- **Web `/graph` entity view.** A Contradictions | Entities tab (`graph-tabs.tsx`)
  switches between the existing contradiction graph and a new `entity-graph-view.tsx`.
  The force-d3 simulation is extracted into a shared `useSimulation` hook
  (`graph-common.ts`) used by both views. Entity view is node-bounded (top-60 by
  `thought_count`) with edges constrained to those nodes; node radius ∝ mention_count,
  edge weight ∝ co-occurrence weight, color by entity_type with a fallback for the
  ~15 non-standard types. (WS2)

### Changed

- **MCP server 0.7.0 -> 0.8.0** (22 tools, unchanged count). Version bump for release
  consistency; no tool or CLI changes. (WS3)
- **Migration 015** applied. Additive — adds `is_code_path` function, updates
  `entity_nodes` and `entity_edges` view definitions to filter noise. (WS1)

### Notes

- The web `/graph` route now shows a tabbed view: Contradictions (v0.4.0) | Entities
  (v0.8.0). CLI is unchanged.
- Deferred to v0.9: entity embeddings, semantic entity search, alias/entity-resolution
  merge, LLM-typed relation edges, depth-2 neighborhoods.

### Cross-repo follow-ups (not part of this release)

- A separate PR on `dagonet/claude-code-toolkit` will sync each variant's
  `CLAUDE.md`, `CLAUDE.local.md`, skill files, and agent definitions to reference
  the 22-tool set at 0.8.0 (unchanged count).

## [0.7.0] - 2026-07-12

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [Karpathy's Wiki vs Open Brain](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Entity co-occurrence graph.** The `entity_descriptions` table (v0.4) held 2,260+
  entity mentions across 585 thoughts, captured on every save but NEVER read — the data
  was stranded. Migration 014 introduces `entity_nodes` (canonical entities by
  `lower(trim(name))`) and `entity_edges` (co-occurrence pairs, weight = shared-thought
  count) views — pure SQL self-joins, zero LLM cost, self-maintaining. Three new RPCs:
  `entity_search`, `entity_neighbors` (1-hop), `related_thoughts_via_entities`
  (hub-suppression: degree cap + inverse-frequency scoring so a rare shared entity
  outranks a hub). (WS1)
- **Three new MCP tools.** Tool count: 19 -> 22. `entities_search(query, entity_type?,
  limit?)` — full-text entity lookup; `entities_graph(entity, max_nodes?)` — depth-1
  entity neighborhood, returns `{entity, neighbors}`; `thoughts_search_expanded(query,
  project?, limit?, recency_halflife_days?)` — semantic search + 1-hop entity expansion
  via `related_thoughts_via_entities`. `match_thoughts_v2` unchanged; expansion leg
  degrades gracefully; base-search failure surfaces as an error. (WS2)
- **New disable family.** `OPEN_BRAIN_TOOLS_DISABLED` now accepts `entities` alongside
  `wiki`, `contradictions`, and `tasks`. (WS2)

### Changed

- **MCP server 0.6.0 -> 0.7.0** (19 -> 22 tools). New `entities` tool family
  (`entities_search`, `entities_graph`) plus `thoughts_search_expanded` on the
  `thoughts` family. (WS3)
- **Migration 014** applied. Additive DDL creating `entity_nodes` + `entity_edges`
  views and the `entity_search`, `entity_neighbors`, `related_thoughts_via_entities`
  RPCs. (WS1)

### Fixed

- **#29: Dollar-quote SQL lint.** `hooks/run-gate.sh` now accepts dollar-quoted strings
  (`$$...$$`) in SQL files, ending false positives on migration files with dollar-quote
  delimiters. (WS1)

### Notes

- Edges are co-occurrence-based (untyped). The canonical entity is the normalized name
  (`lower(trim(name))`). Deferred to v0.8: LLM-typed relation edges, alias merge
  (React = ReactJS), entity embeddings, web entity graph view, depth-2 neighborhoods.
- CLI and web dashboard are unchanged in this release.

### Cross-repo follow-ups (not part of this release)

- A separate PR on `dagonet/claude-code-toolkit` will sync each variant's
  `CLAUDE.md`, `CLAUDE.local.md`, skill files, and agent definitions to reference
  the 22-tool set (was 19) and document the `entities` disable family.

## [0.6.0] - 2026-07-12

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [Karpathy's Wiki vs Open Brain](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Lifecycle status.** New `lifecycle_status` column (`active`/`superseded`/`archived`)
  on `thoughts`. `match_thoughts_v2` now accepts an `include_archived` boolean param
  (default false); results surface `lifecycle_status`. The supersede tool also sets the
  old thought to `'superseded'`. (WS1)
- **Archived-aware ranking.** Archived thoughts are excluded from default search results
  unless `include_archived=true`. Superseded ranking logic is unchanged (still uses the
  `NOT EXISTS` anti-join). (WS1)
- **Nightly auto-archival** (`{job:"archive"}`). Pure SQL, zero LLM cost. Resolved action
  items older than `ARCHIVE_RESOLVED_ACTION_DAYS` (default 90) and cold
  notes/references/questions never retrieved for `ARCHIVE_COLD_DAYS` (default 180) are
  set to `lifecycle_status = 'archived'`. Decisions and insights are NEVER auto-archived.
  Scheduled daily at 05:07 UTC via pg_cron. (WS2)
- **Nightly consolidation** (`{job:"consolidate"}`, weekly Sunday 06:07 UTC).
  `consolidation_candidates` RPC finds high-signal topics with no compiled wiki page;
  compiles via `compile-wiki`, budget-capped by `CONSOLIDATE_BUDGET` (default 5) and
  `CONSOLIDATE_MIN_THOUGHTS` (default 3). (WS2)
- **Task-state API.** New `tasks` table (migration 013) with 4 MCP tools:
  `task_create`, `task_get`, `task_list`, `task_update`. Project-scoped, with
  `status_history` array for auditable transitions, soft-delete via `cancel` status.
  Tool count: 15 -> 19. (WS4)
- **New disable family.** `OPEN_BRAIN_TOOLS_DISABLED` now accepts `tasks` alongside
  `wiki` and `contradictions`. (WS4)
- **Eval: archived-exclusion golden queries.** Deterministic fixtures verify archived
  thoughts are excluded from default `match_thoughts_v2` results and included when
  `include_archived=true`. (WS5)

### Changed

- **MCP server 0.5.0 -> 0.6.0** (15 -> 19 tools). `thoughts_search` now surfaces
  `lifecycle_status` and accepts the `include_archived` param. New `task_*` tool family
  with 4 tools. (WS3 + WS4)
- **Migrations 012 + 013** applied. Migration 012 adds `lifecycle_status`,
  `archive_thought`, `consolidation_candidates`, and updates `match_thoughts_v2` to
  11 arguments. Migration 013 creates the `tasks` table. (WS1 + WS4)

### Cross-repo follow-ups (not part of this release)

- A separate PR on `dagonet/claude-code-toolkit` will sync each variant's
  `CLAUDE.md`, `CLAUDE.local.md`, skill files, and agent definitions to reference
  the 19-tool set (was 15) and document the `lifecycle` + `tasks` disable families.

## [0.5.0] - 2026-07-12

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [Karpathy's Wiki vs Open Brain](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Hybrid ranking** (`match_thoughts_v2`). New SQL function re-ranks HNSW over-fetched
  candidates (4x match_count, min 50) with recency decay, salience multiplier, contradiction
  penalty, and superseded-thought exclusion. Every factor has a KNOWN mathematical form with
  analytic floor (0.05 for old critical decisions). The original `match_thoughts` (pure cosine)
  remains unchanged for backward compat — v2 is additive only. (WP1)
- **Near-duplicate detection.** After capture, a new `find_near_dups` RPC checks the 30-day
  window for cosine-similar thoughts above `NEAR_DUP_THRESHOLD` (default 0.92). The new thought
  is ALWAYS inserted — no silent dedup. The response carries an optional `duplicate_candidate`
  hint with thought ID, preview, and similarity. (WP2)
- **Salience rating.** The existing gpt-4o-mini classification call (JSON mode) now returns
  `salience` 1–5 (5 = critical decision, 1 = throwaway) in the same response — no new LLM call.
  Missing/invalid values become NULL, scored as neutral (3) by `match_thoughts_v2`. (WP2)
- **Project scoping.** `ThoughtInput` gains `project?: string` accepted by the capture endpoint.
  When set, the `project` column is populated alongside the existing `metadata.project` convention
  (column takes precedence). `match_thoughts_v2`, `thoughts_recent`, and the `OPEN_BRAIN_DEFAULT_PROJECT`
  env var enable per-repo memory isolation — each workspace can pin itself to its own project scope.
  (WP2 + WP3)
- **`thoughts_supersede` MCP tool** (tool #15). Marks one thought as superseding another;
  superseded thoughts are excluded from default search results. Direction is unambiguous: "A
  supersedes B" means B is superseded and dropped from results unless `include_superseded` is
  passed. (WP3)
- **Retrieval tracking.** A fire-and-forget `increment_retrieval` RPC updates `retrieval_count`
  and `last_retrieved_at` after every search. Accumulated signal feeds consolidation in v0.6.
  (WP3)
- **Eval harness.** Fully deterministic synthetic fixture set (17 thoughts, 1536-d unit vectors
  from orthogonal centroids + seeded LCG noise) with 6 golden queries covering recency ranking,
  contradiction demotion, superseded exclusion, recency floor, project filtering, and fresh
  insight boost. Runner reports recall@5/10 and MRR for v1 vs v2. CI-safe when `SUPABASE_URL`
  is unset. (WP5)
- **Nightly automation.** New `run-nightly-jobs` edge function with two jobs: contradictions
  sweep (`NIGHTLY_CONTRADICTION_LIMIT`, default 100) and stale-wiki recompile (`NIGHTLY_COMPILE_BUDGET`,
  default 5). Global `MAX_LLM_CALLS_PER_JOB` budget cap (default 50). `docs/cron-setup.sql`
  documents pg_cron + pg_net scheduling at 03:00/04:00. (WP6)
- **CLI `--project` flag** on `capture` and `import` commands. When the response includes a
  `duplicate_candidate`, prints: `Near-duplicate of <id> (<similarity>): "<preview>" — consider
superseding.` (WP4)

### Changed

- **MCP server 0.3.0 → 0.5.0** (14 → 15 tools). `thoughts_search` now calls `match_thoughts_v2`
  and surfaces `score`, `salience`, and `project` in results. New optional params: `project`,
  `recency_halflife_days`, `include_superseded`, `apply_contradiction_penalty`. `thoughts_capture`
  accepts `project` and renders `duplicate_candidate` as guidance text. `thoughts_recent` accepts
  `project` filter. `OPEN_BRAIN_DEFAULT_PROJECT` env var scopes all tools when the caller omits
  `project`. (WP3)
- **CLI 1.1.0 → 1.2.0.** New `--project` flag, expanded usage text, export of `captureSingleThought`
  for programmatic use. (WP4)
- `match_thoughts` is now part of the migration system (migration 008) — previously it only lived
  in `mcp-server/sql/match_thoughts.sql`, applied manually. Fresh Supabase deploys get it
  automatically. The `mcp-server/sql/match_thoughts.sql` file is deprecated as a pointer to the
  migration. (WP1)

### Fixed

- **Self-match in near-duplicate detection.** `find_near_dups` now accepts `exclude_id` (uuid)
  so the just-inserted thought is excluded from its own near-dup candidates. (PR #14 review)
- **Embedding format for RPC calls.** JSON.stringify() the embedding array before passing to
  `supabase.rpc()`, matching the convention used by detect-contradictions and semantic-search.
  (PR #14 review)
- **Empty-string project.** Blank/whitespace `project` is treated as null (coalesces to
  `metadata.project` then null). (PR #14 review)
- **NaN threshold safety.** Validation ensures `NEAR_DUP_THRESHOLD` is a number in (0, 1];
  NaN or out-of-range falls back to 0.92. (PR #14 review)

### Migrations

- `008_project_salience_supersedes.sql` — Additive DDL (`ADD COLUMN IF NOT EXISTS`,
  `CREATE INDEX IF NOT EXISTS`): `project`, `salience`, `supersedes_id`, `retrieval_count`,
  `last_retrieved_at`. Also establishes `match_thoughts` (SECURITY DEFINER, GRANT TO anon)
  in the migration system. Backfills `project` from `metadata->>'project'`.
- `009_hybrid_ranking.sql` — `match_thoughts_v2` with hybrid ranking (SECURITY DEFINER,
  GRANT TO anon). Additive only — does NOT redefine `match_thoughts`.
- `010_near_dup.sql` — `find_near_dups(embedding, similarity_threshold, match_count, exclude_id)`
  RPC (SECURITY DEFINER, GRANT TO anon).
- `011_track_retrieval.sql` — `increment_retrieval(ids uuid[])` RPC (SECURITY DEFINER,
  GRANT TO anon).

### Upgrading from v0.4.x

1. Pull this branch; rebuild `mcp-server` and `cli` (`npm install && npm run build` in each).
2. Apply migrations 008–011 against a **preview branch** first (see the smoke-test recipe in [`docs/upgrading.md`](docs/upgrading.md#smoke-test-recipe-recommended)).
   Migrations are strictly additive — no column drops or type changes.
3. Verify `match_thoughts` was created by migration 008: run `SELECT * FROM information_schema.routines
WHERE routine_name = 'match_thoughts'` in the SQL editor.
4. Deploy the updated edge function:
   ```bash
   supabase functions deploy capture-thought --use-api
   supabase functions deploy run-nightly-jobs --use-api
   ```
5. Restart Claude Code. The MCP server picks up 15 tools on next launch.
6. Optional: set `OPEN_BRAIN_DEFAULT_PROJECT` in your workspace's `.mcp.json` to pin memory scope.
7. Optional: set up nightly cron per `docs/cron-setup.sql` (requires pg_cron + pg_net).

### Cross-repo follow-ups (not part of this release)

- A separate PR on `dagonet/claude-code-toolkit` will sync each variant's `CLAUDE.md`,
  `CLAUDE.local.md`, skill files, and agent definitions to reference the 15th tool (`thoughts_supersede`)
  alongside existing `thoughts_*` references, and document the new search/capture/recent params
  and `OPEN_BRAIN_DEFAULT_PROJECT` env var.

## [0.4.1] - 2026-06-05

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [video](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Fixed

- **Wiki citation fidelity at large clusters.** `compile-wiki` previously asked the
  model to echo full 36-char thought UUIDs into its `citations` array. OpenAI
  Structured Outputs `strict` mode enforces the UUID _shape_ but not set
  membership, so at ~80-thought clusters the model emitted plausible-but-invented
  UUIDs; the old whole-paragraph drop then amplified this into near-empty pages
  (one 80-thought topic compiled to 3 cited sources, `partial=true`). The model
  now cites by a small bracketed `[n]` index shown next to each note and the
  server maps the index back to a UUID — citation validity went from a handful of
  survivors to **100%** on the same cluster.
- **Graceful citation salvage.** Out-of-range indices are stripped individually
  and a paragraph survives if it retains ≥1 valid citation (was: drop the entire
  paragraph on any bad citation). Inline `[n]` markers the model echoes into prose
  are stripped at render time.

### Added

- **`citation_validity`** (valid / attempted citations) in the `compile-wiki`
  response as the fidelity signal — distinct from cluster-coverage, which is a
  synthesis property, not a defect. Response also reports `cited`, `cluster_size`,
  and `model`; a low-validity warning is logged.
- **`WIKI_COMPILE_MODEL`** env var (default `gpt-4o-mini`) to escalate the compile
  model without code changes.

## [0.4.0] - 2026-04-30

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [GraphRAG tutorial](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Entity descriptions.** A parallel LLM extraction call during capture writes
  rich descriptions for key entities (people, projects, technologies) into a new
  `entity_descriptions` table. Fails gracefully — doesn't block thought capture.
- **Contradiction graph visualization.** New `/graph` route in the web dashboard
  with a force-directed SVG graph. Nodes = thoughts (colored by type, sized by
  contradiction count); edges = contradiction pairs (weighted by severity).
  Click any node or edge to see details in a slide-out panel.
- **Graph nav item** in the sidebar.

### Changed

- `_shared/process-thought.ts` now runs `extractEntityDescriptions` in parallel
  with embedding and metadata extraction via `Promise.allSettled`.

### Migrations

- `007_entity_descriptions.sql` — strictly additive; new `entity_descriptions`
  table with FK to `thoughts` and RLS anon SELECT policy.

## [0.3.0] - 2026-04-26

Inspired by Andrej Karpathy's [LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
via Nate B Jones' [Karpathy's Wiki vs Open Brain](https://www.youtube.com/watch?v=dxq7WtWxi44).

### Added

- **Wiki layer.** New `compile-wiki` edge function compiles a markdown page per
  topic slug from the user's captured thoughts. Every paragraph cites the
  thought IDs it was drawn from; citations are validated against the input set
  with a one-shot retry. Pages are append-only versioned; the latest version
  per slug is exposed via the `current_wiki_pages` view.
- **Contradiction surfacing.** New `detect-contradictions` edge function walks
  recent thoughts, finds embedding-similar pairs, and asks an LLM judge whether
  each pair contradicts. Surfaces results in a new `contradictions` table with
  `severity` (1–5) and `confidence` (0–1) columns and a functional unique
  index for unordered-pair dedupe.
- **Six new MCP tools** in `mcp-server@0.3.0`: `wiki_get`, `wiki_list`,
  `wiki_refresh`, `contradictions_list`, `contradictions_resolve`,
  `contradictions_audit`.
- **CLI:** `brain wiki get|list|refresh|reject` and `brain audit [--resolve …]`
  subcommands.
- **Web dashboard:** new `/wiki` (list + `[slug]` detail with inline source
  quotes, staleness banner, "Reject this page" form) and `/contradictions`
  (list + `[id]` detail with resolve form) routes. Layout footer attributes
  the inspiration chain.
- **Per-repo opt-out.** `OPEN_BRAIN_TOOLS_DISABLED=wiki,contradictions` env var
  in `.mcp.json` silences the wiki and contradictions tool families per
  workspace.
- **Privacy:** `WIKI_TOPIC_DENYLIST` env var (comma-separated slugs) excludes
  matching topics from wiki compilation and contradiction detection on both
  the candidate side and the neighbour side.
- **Tunable decay:** `WIKI_DECAY_DAYS` env var (default `90`) controls the
  recency-decay rate inside `compile-wiki`'s cluster ranking.

### Changed

- The MCP server now ships **conditional wiki-first behaviour**: agents call
  `wiki_list({limit:1})` first; in repos with no wiki content, behaviour is
  unchanged from v0.2.0. In repos with wiki content, agents prefer the
  compiled page when fresh (`stale_since_n_thoughts ≤ 5`,
  `open_contradictions_count = 0`, `compiled_at` ≤ 7 days).
- `_shared/openai.ts` gained a `chatCompletionsStructured` helper that uses
  OpenAI's `response_format: { type: 'json_schema' }` Structured Outputs path
  alongside the existing `json_object` helper.

### Migrations

- `005_wiki.sql` — strictly additive; no `ALTER TABLE thoughts`. Adds:
  - extensions: `unaccent`, `pgcrypto`
  - functions: `slugify(text)`, `thoughts_by_slug(slug, limit)`
  - views: `topic_counts`, `current_wiki_pages`, `wiki_page_staleness`
  - tables: `contradictions`, `wiki_pages`, `wiki_sources`
  - RLS policies for anon SELECT and authenticated SELECT/UPDATE

### Upgrading from v0.2.x

1. Pull this branch; rebuild `mcp-server` and `cli` (`npm install && npm run build` in each).
2. Apply migration `005_wiki.sql` (and `006_contradictions_anon_update.sql`)
   against a Supabase **preview branch** first — see the
   "Upgrading from v0.2.x" section of [`docs/upgrading.md`](docs/upgrading.md) for the 6-step smoke-test
   recipe. Confirm `\d thoughts` is byte-identical before and after.
3. Deploy the new edge functions:
   - `supabase functions deploy compile-wiki`
   - `supabase functions deploy detect-contradictions`
4. Restart Claude Code. The MCP server picks up the new tool list and the
   updated `instructions` on next launch.
5. Optional: run `brain wiki refresh --all` to compile your first wiki pages,
   then visit `/wiki` in the dashboard.
6. Roll back by pinning `mcp-server` to `0.2.0` in `.mcp.json` and skipping the
   migration; old tools and behaviour are unchanged.

### Cross-repo follow-ups (not part of this release)

- A separate PR on `dagonet/claude-code-toolkit` will sync each variant's
  `CLAUDE.md`, `CLAUDE.local.md`, skill files, and agent definitions to
  reference the new `wiki_*` and `contradictions_*` tools alongside the
  existing `thoughts_*` references, and document `OPEN_BRAIN_TOOLS_DISABLED`
  as the per-repo opt-out.

## [0.2.0] - 2026-03-08

- First write tool (`thoughts_capture`) and proactive MCP `instructions`.

## [0.1.0] - 2026-03-04

- Initial release: capture-thought edge function, CLI, MCP server with 6 read
  tools, Slack webhook integration.
