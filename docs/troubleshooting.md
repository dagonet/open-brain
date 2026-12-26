[Back to README](../README.md)

# Troubleshooting

Symptoms, causes and fixes. Each entry names the document with the details.

- [A function returns 401](#a-function-returns-401)
- [`tasks-feed` returns 401, 405 or 500](#tasks-feed-returns-401-405-or-500)
- [The dashboard shows no data, or refuses a button](#the-dashboard-shows-no-data-or-refuses-a-button)
- [A direct REST read with the anon key returns 401 or 42501](#a-direct-rest-read-with-the-anon-key-returns-401-or-42501)
- [`brain` runs old code after a pull](#brain-runs-old-code-after-a-pull)
- [`task_update` or `brain task set` says it needs migration 019](#task_update-or-brain-task-set-says-it-needs-migration-019)
- [Task numbers need database migration 021](#task-numbers-need-database-migration-021)
- [`supabase link` or `db push` fails with `ProjectRefNotLinkedError` or `AccessTokenRequiredError`](#supabase-link-or-db-push-fails-with-projectrefnotlinkederror-or-accesstokenrequirederror)
- [The MCP server on Node older than 22](#the-mcp-server-on-node-older-than-22)
- [The CLI tests and lint need Node 22.13 or newer](#the-cli-tests-and-lint-need-node-2213-or-newer)
- [`entrypoint path does not exist` on Windows](#entrypoint-path-does-not-exist-on-windows)
- [The near-duplicate hint never appears](#the-near-duplicate-hint-never-appears)
- [The `private` schema is exposed](#the-private-schema-is-exposed)
- [Capture without an OpenAI key](#capture-without-an-openai-key)
- [The SQL editor warns about a temporary table](#the-sql-editor-warns-about-a-temporary-table)

## A function returns 401

Applies to `capture-thought`, `compile-wiki`, `detect-contradictions` and `run-nightly-jobs`. They accept only the service-role key.

- **You sent the anon key, a user token or nothing.** All three get `401`. Send the service-role key as `Authorization: Bearer <key>`.
- **You sent an `sb_secret_...` key.** It is not a JWT, so the gateway's `verify_jwt` check rejects it. Use the **legacy `service_role` JWT** (`eyJ...`, Settings > API) in `BRAIN_SERVICE_KEY`, the MCP server's `SUPABASE_SERVICE_ROLE_KEY`, the dashboard's `SUPABASE_SERVICE_ROLE_KEY` and the Vault secret behind pg_cron. See [`security.md`](security.md#keys).
- **`verify_jwt` is off for a function that should have it on.** Someone ran `supabase functions deploy --no-verify-jwt` without a function name, which redeploys every function with verification off. Redeploy each function by name (`supabase functions deploy capture-thought`, and so on); the config pins the right values. See [`edge-functions.md`](edge-functions.md#verify_jwt).
- **The reverse:** `tasks-feed` or `slack-webhook` returns `401` for a request that should pass because the gateway is still verifying JWTs. Redeploy that function by name and confirm its `[functions.<name>]` entry with `verify_jwt = false` in `supabase/config.toml`.

## `tasks-feed` returns 401, 405 or 500

| Status | Meaning |
| ------ | ------- |
| `401` | The bearer token is missing, malformed or wrong. It is compared in constant time against the `TASKS_FEED_TOKEN` function secret. If a correct token still gets `401`, see the second bullet above. An unauthenticated caller gets `401` only when the secret is set and at least 32 characters long; otherwise it gets `500` first. |
| `405` | The method is not `GET`. The method is checked after the token, so an unauthenticated caller sees `401` (or `500`, see below), not `405`. |
| `500` | `TASKS_FEED_TOKEN` is not set or is shorter than 32 characters (the function fails closed and compares nothing), or the database call failed. Generate a longer token with `openssl rand -hex 32` and set it with `supabase secrets set TASKS_FEED_TOKEN=<token>`. |

Contract and checks: [`edge-functions.md`](edge-functions.md#tasks-feed).

## The dashboard shows no data, or refuses a button

- **Empty dashboard.** The signed-in account is not in `public.owners`, so row-level security returns no rows. Migration 017 seeds the table only when `auth.users` holds exactly one user; on a new install the migrations usually ran before your user existed. Add yourself in the SQL editor (the id is under Authentication > Users):

  ```sql
  insert into public.owners (user_id) values ('<your-user-id>');
  ```

- **Refresh, reject or resolve buttons are refused.** `OWNER_USER_IDS` (the dashboard's server-only variable) is unset, empty, or does not include your id. It fails closed. Set it in `web/.env.local` and in Vercel for Production and Preview, then redeploy.
- **"no row was updated" when resolving a contradiction.** Your id is in `OWNER_USER_IDS` but not in `public.owners`: the web check passes, the database refuses the write. Add the id to `public.owners`.
- **Refresh or note saving fails with 401.** The dashboard's `SUPABASE_SERVICE_ROLE_KEY` is missing or is an `sb_secret_...` key. See the first entry above.
- **Login fails with "Email logins are disabled" (`422 email_provider_disabled`).** The email provider is off. The shipped `supabase/config.toml` keeps it on (`[auth.email] enabled = true`), so someone set `[auth.email] enabled = false`, in a local copy or in a config that was pushed to the hosted project with `supabase config push`. Set it back to `true` (CLI 2.x reads the older `[auth.email] enable_signup` key instead, so set whichever key your CLI uses) and, on a local stack, run `supabase stop`, then `supabase start`. On a hosted project, switch **Email** back on under Authentication > Providers. Review `config.toml` before any `supabase config push`: it pushes the whole local auth config.

Keep the two owner lists equal: [`security.md`](security.md#the-owner-list). Setup: [`dashboard.md`](dashboard.md).

## A direct REST read with the anon key returns 401 or 42501

Expected. Since migration 016 the anon key has no access to tables, views or functions, so `curl` against `/rest/v1/thoughts` with it returns `401` or error `42501` (permission denied). That is the lockdown working; confirm with [`sql/verify-anon-lockdown.sql`](sql/verify-anon-lockdown.sql).

If a local tool used to read the `tasks` table with the anon key, switch it to [`tasks-feed`](edge-functions.md#tasks-feed) (bearer token) or give it the service key.

## `brain` runs old code after a pull

`brain` runs the compiled `cli/dist/`, so it keeps the old code until you rebuild:

```bash
npm ci --prefix cli && npm run build --prefix cli
```

The same applies to the MCP server (`npm run build` in `mcp-server/`, then restart Claude Code). Check the CLI version with `brain --version`.

## `task_update` or `brain task set` says it needs migration 019

The message starts `task_update needs database migration 019 (task_apply_update)` (MCP) or `task set needs database migration 019 (task_apply_update)` (CLI). The tool or command is newer than the hosted database: `task_apply_update()` does not exist there yet, and there is no fallback. Apply the migration, then call again:

```bash
supabase db push --remote
```

On CLI 2.x use `--linked` instead of `--remote`. Link the checkout first if it is not linked ([how](#supabase-link-or-db-push-fails-with-projectrefnotlinkederror-or-accesstokenrequirederror)). See [`upgrading.md`](upgrading.md).

## Task numbers need database migration 021

The message starts `Task numbers need database migration 021 (tasks.number)`. The MCP server or CLI is newer than the hosted database: `tasks.number` does not exist there yet. It shows up for compact `task_list`, `brain task list` and any call that names a task as `12` or `T-12`; calls by UUID still work. Apply the migration, then call again:

```bash
supabase db push --remote
```

On CLI 2.x use `--linked` instead of `--remote`. Link the checkout first if it is not linked (next entry). See [`upgrading.md`](upgrading.md).

## `supabase link` or `db push` fails with `ProjectRefNotLinkedError` or `AccessTokenRequiredError`

- **`supabase db push --remote` prints `ProjectRefNotLinkedError` ("Cannot find project ref. Have you run supabase link?").** This checkout is not linked to your hosted project.
- **`supabase link` prints `AccessTokenRequiredError` ("Access token not provided").** There is no access token on this machine: you have not run `supabase login` and `SUPABASE_ACCESS_TOKEN` is not set.

Log in once per machine (or set `SUPABASE_ACCESS_TOKEN`), link this checkout, then repeat the command:

```bash
supabase login
supabase link --project-ref <project-ref>
```

See [`install.md`](install.md#3-deploy-the-database).

## The MCP server on Node older than 22

The MCP server needs Node 22 or later: `mcp-server/package.json` declares `engines.node >=22`, and so does `openai` 7. On an older Node, `npm ci --prefix mcp-server` prints `EBADENGINE` (Unsupported engine) warnings and still installs; it stops with an error only when npm's `engine-strict` is set. Older Node is unsupported and untested, so do not rely on it even if the server starts. Check `node --version`, upgrade to Node 22 or later, then rebuild: `npm ci --prefix mcp-server && npm run build --prefix mcp-server`, and reconnect `open-brain` with `/mcp`.

## The CLI tests and lint need Node 22.13 or newer

The CLI runs and builds on Node 18 and later, but `npm ci` warns below 22.13; the test suite (vitest 5) and ESLint 10 need Node 22.13 or newer. If `npm test --prefix cli` or ESLint fails on an older Node, upgrade Node (the dashboard needs 20.9 or newer, so 22.13 or newer covers everything). See [`cli.md`](cli.md#install-and-rebuild).

## `entrypoint path does not exist` on Windows

`supabase functions deploy` bundles with Docker by default. When Docker's volume mounts cannot read your project drive (common when the repo lives on a non-`C:` drive like `G:\`), the bundler fails with this error. Bundle server-side instead:

```bash
supabase functions deploy capture-thought --use-api
```

Still name the function. See [`edge-functions.md`](edge-functions.md#deploy-and-secrets).

## The near-duplicate hint never appears

Captures work but you never see the `Near-duplicate of ...` line in the CLI or the `duplicate_candidate` hint in Claude. The deployed `capture-thought` predates the fix that returns the hint under the declared name. Redeploy it by name:

```bash
supabase functions deploy capture-thought
```

Also check `NEAR_DUP_THRESHOLD` (default 0.92): a higher value reports fewer matches. See [`configuration.md`](configuration.md#edge-function-secrets).

## The `private` schema is exposed

Since migration 018 the owner check lives in `private.is_owner()`, in a schema the REST API must not expose. On a hosted project open **Project Settings > API > Exposed schemas**: only `public` and `graphql_public` (the defaults) should be listed. Remove `private` if it is there, then rerun [`sql/verify-anon-lockdown.sql`](sql/verify-anon-lockdown.sql). See [`security.md`](security.md#database-lockdown-migration-by-migration).

## Capture without an OpenAI key

If `capture-thought` has no `OPENAI_API_KEY` (or OpenAI is unreachable), the call still returns `200` and the text is stored. But the thought has no embedding, type `note` and `processing_status = failed`, so semantic search never finds it. `brain` and Claude show a normal confirmation, so the failure is easy to miss.

Fix: `supabase secrets set OPENAI_API_KEY=sk-...` for new captures. **Setting the key does not repair a thought that is already stored without an embedding.** There is no reprocess command (CLI or MCP). The MCP tool `thoughts_capture` and `brain import` use a key derived from the text, so capturing the same text again that way returns the broken row (`capture-thought` looks the key up first, and the lookup also finds soft-deleted rows, so deleting it does not help either). To repair one: re-capture the text with `brain "<text>"` (it sends a fresh random key, so a new row is created), then delete the broken row with `thoughts_delete` in Claude. A reprocess command would be a new feature. Failed rows can be found with `select id, raw_text from thoughts where processing_status = 'failed'`, and `system_status` (in Claude) lists recent failures. A thought stored as `partial` had its metadata extraction fail while the embedding worked. Details: [`edge-functions.md`](edge-functions.md#capture-thought).

## The SQL editor warns about a temporary table

[`sql/verify-owner-scope.sql`](sql/verify-owner-scope.sql) creates a `TEMP` table for its results, and the Supabase SQL editor warns that a table is created without row-level security. It is a session-local table that is dropped at the end of the transaction. Choose **Run without RLS** and let it run as a whole; no error afterwards means the check passed ([`security.md`](security.md#the-verify-scripts)).
