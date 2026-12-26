[Back to README](../README.md)

# The `brain` command

Capture thoughts from a shell, import notes in bulk, export to Obsidian, compile wiki pages, audit contradictions, and list and update tasks. The CLI is TypeScript with zero runtime dependencies (`cli/`, version 1.5.0). It talks to your Supabase project's edge functions and REST API.

## Install and rebuild

The package is not published to npm. Build it from a clone of the repository:

```bash
npm ci --prefix cli
npm run build --prefix cli
npm install -g --install-links=false ./cli       # from the repo root; links `brain` onto your PATH (PowerShell: npm install -g --install-links=false .\cli)
brain "your thought here"
```

Without the global install, run `node cli/dist/brain.js "your thought here"` or point a launcher script at it.

**After every `git pull`, rebuild:** `npm ci --prefix cli && npm run build --prefix cli`. `brain` runs the compiled `cli/dist/`, so until you rebuild it keeps running the old code.

Node.js 18+ runs the CLI and builds it, but `npm ci` warns below 22.13; the CLI test suite (vitest 5) and ESLint 10 need 22.13+.

## Configuration

The CLI reads environment variables first, then `~/.brain/config.json`. Each field is resolved on its own.

| Setting | Environment variable | Config file field | Notes |
| ------- | -------------------- | ----------------- | ----- |
| API base URL | `BRAIN_API_URL` | `api_url` | Required. |
| Service-role key | `BRAIN_SERVICE_KEY` | `service_key` | Required by every command. |
| Anon key | `BRAIN_API_KEY` | `api_key` | Unused: no command sends it. Old configs may keep it. |
| Default project | `OPEN_BRAIN_DEFAULT_PROJECT` | none | Optional. Default `--project` for `brain task list`; `brain task set` does not read it. |

```bash
export BRAIN_API_URL="https://<project-ref>.supabase.co"
export BRAIN_SERVICE_KEY="<service-role-key>"
```

Or create `~/.brain/config.json`:

```json
{
  "api_url": "https://<project-ref>.supabase.co",
  "service_key": "<service-role-key>"
}
```

**`api_url` is the API base URL.** The CLI uses `<base>/rest/v1` for REST and `<base>/functions/v1/<name>` for functions, so a local Supabase stack works with `"api_url": "http://127.0.0.1:54321"`. A trailing slash is ignored, and any other path is treated as a base prefix (for a reverse proxy). The older capture function URL form (`https://<project-ref>.supabase.co/functions/v1/capture-thought`) is still supported.

- Plain `http` to a non-loopback host is refused: only `localhost`, `127.0.0.1` and `[::1]` may use `http`; any other host must use `https`. The CLI then exits with an error before sending anything. The message names the source (`BRAIN_API_URL` or `api_url in ~/.brain/config.json`) and does not print the value; when it refuses `http`, it prints only the protocol and host (and port, if any), for example `http://example.com`, never the path, credentials or query string. `import --dry-run` sends nothing and is not affected.
- The CLI does not follow redirects, so the service key is never forwarded to another host. If a call is refused for that reason, the error shows the cause, for example `Could not reach the API (unexpected redirect)`.

**The service key.** Database access is closed to the anon key, so `sync-vault`, `wiki get`, `wiki list`, `wiki refresh`, `task list`, `task set`, `audit` and `audit --resolve` all need the service-role key. `brain "<thought>"`, `import` and `wiki reject` call `capture-thought`, which is also service-role only; `audit` and `wiki refresh` call `detect-contradictions` / `compile-wiki`, which accept only the **legacy `service_role` JWT** (`eyJ...`, Dashboard > Settings > API), not an `sb_secret_...` key ([`security.md`](security.md#keys)). If neither `BRAIN_SERVICE_KEY` nor `service_key` is set, the CLI exits with an error.

## Capture

```bash
brain "Met with Sarah today, she's considering consulting"
brain "Switch the build to esbuild" --project my-repo     # scope to a project
```

On success it prints what was extracted:

```
✓ Thought captured
  Type: decision
  People: Sarah Johnson
  Topics: consulting
  Action: Follow up with Sarah about consulting timeline
```

If a retried request reuses the idempotency key (a fresh `brain "<thought>"` run never does):

```
∼ Duplicate thought (already captured)
```

If a near-duplicate of a recent thought exists, the CLI also prints a `ℹ Near-duplicate of <id> (<similarity>): "<preview>" — consider superseding.` line. The MCP tool `thoughts_supersede` marks the new thought as replacing the old one. (The hint needs `capture-thought` from release 0.9.0 deployed.)

Options: `--project <name>` stores the thought under a project; put it **after** the text.

## Flags, help and version

```bash
brain --version              # also: brain -V; prints the CLI version
brain help                   # also: brain --help, brain -h; prints usage
brain -- "-x is a flag"      # capture text that starts with a dash
```

- If the **first** argument starts with `-` and is not known (for example `brain --bogus`), it is an error: a message with a hint on stderr, exit code 1, nothing is captured. Put `--` first to capture such text, e.g. `brain -- "- buy milk"`. Wrappers that pass arbitrary text should call `brain -- "$TEXT"`. (`--project` before the text is reported as such: it must come after the text.)
- `--help` / `-h` also work on `import`, `sync-vault`, `audit`, `wiki ...` and `task ...`: they print usage and exit 0 without importing, exporting or calling the server. For `wiki`, `--help` / `-h` in any position wins (so `brain wiki refresh --all -h` only prints help). Side effect: a `wiki reject --reason` value of exactly `-h` or `--help` prints help too; the wiki parsers have no `--` escape, so word the reason differently. `import` and `sync-vault` reject an unknown dash-prefixed argument where the path goes; write `./-name` for a path that really starts with a dash. The same goes for `task set`: `--note -h` (space form) prints help and writes nothing; write `--note=-h`.
- The first word is a command when it is exactly `import`, `sync-vault`, `audit`, `wiki` or `task`. A thought that starts with such a word must be one quoted argument (`brain "task force meeting notes"` is captured) or come after `--`: `brain -- task` captures the word itself. An unquoted `brain task force meeting` is not a capture; it runs the `task` command and fails with `unknown task subcommand: force`.
- The bare word `help` is reserved only when it is the **only** argument. `brain "help me remember X"` is one argument and is captured as a thought; to capture the single word, use `brain -- help`.
- The same goes for text beginning with a dash inside quotes, such as `brain "--version"`: it is the flag, not a thought. Use `brain -- "--version"`.

## Import

Import memories from a file, one per line (a leading `[YYYY-MM-DD]` is stored as metadata):

```bash
brain import memories.txt
brain import claude-export.txt --source import-claude      # provenance tag
brain import chatgpt-export.txt --source import-chatgpt
brain import memories.txt --dry-run                        # preview, send nothing
```

| Option | Meaning |
| ------ | ------- |
| `--source <name>` | Source tag, default `import`. Use `import-claude` or `import-chatgpt` for provenance. |
| `--delay <ms>` | Delay between API calls, default 500. |
| `--dry-run` | Parse and preview without importing. |
| `--project <name>` | Store every imported thought under a project. |

Re-running is safe: the idempotency key is a SHA-256 of `source:normalized_text`.

## Export to Obsidian

```bash
brain sync-vault ~/vaults/brain               # write one markdown file per thought
brain sync-vault ~/vaults/brain --dry-run     # preview changes
```

## Wiki

These commands use the `compile-wiki` edge function and the `current_wiki_pages` and `topic_counts` views.

```bash
brain wiki get open-brain                     # print the latest page for a slug
brain wiki list --limit 10                    # newest first
brain wiki refresh open-brain                 # recompile one slug
brain wiki refresh --all                      # top 25 slugs by thought count
brain wiki refresh --all --top 50             # change the top-N
brain wiki refresh --dry-run --all            # compile/refuse split, no LLM, writes nothing
brain wiki reject <page_id> --reason "..."    # log a rejection that nudges the next refresh
```

A topic needs at least 3 thoughts to be compiled; smaller ones are refused. `--dry-run` predicts cost before a full refresh. `wiki reject` captures a `wiki-feedback` thought (via `metadata.kind`).

## Tasks

`brain task list` is read-only: it sends GET requests to the `tasks` table through PostgREST with the service key and writes nothing. It is meant for scripts such as a reminder hook that counts stale or unplanned tasks without going through MCP. It filters like the MCP `task_list` tool.

```bash
brain task list                                          # newest 50 tasks, one line each
brain task list --status open,in_progress --stale-days 14   # not updated for 14+ days
brain task list --priority-missing --sort priority       # no priority set
brain task list --status open,in_progress,blocked --stale-days 14 --count   # just the number
brain task list --json --limit 200                       # compact JSON array
```

| Option | Meaning |
| ------ | ------- |
| `--project <name>` | MCP `project`. Only this project. Falls back to `OPEN_BRAIN_DEFAULT_PROJECT` (the variable the MCP server uses); without either, all projects. |
| `--status <a,b,c>` | MCP `statuses`. Comma list of `open`, `in_progress`, `blocked`, `done`. Anything else is an error. |
| `--stale-days <N>` | MCP `stale_days`. Only tasks whose `updated_at` is earlier than now minus N days. N is an integer from 1 to 36500. |
| `--priority-missing` | MCP `priority_missing`. Only tasks without a priority. |
| `--sort created\|priority` | MCP `sort`. `created` (default): newest first. `priority`: priority 1 first, unset last, then oldest update first. |
| `--limit <N>` | MCP `limit`. Max rows, default 50. |
| `--count` | CLI only. Print only the number of matching tasks. |
| `--json` | CLI only. Print a JSON array of `{id, number, title, status, priority, created_at, updated_at, planned, plan_shape}` (the rows MCP returns with `compact: true`). `plan_shape` is `object`, `text` (an older plain-text `metadata.plan`; such a task is never `planned`), `none` (no plan) or `other`. The tab-separated output has no `plan_shape` column. |

MCP's single `status` and `priority` filters have no CLI flag (use `--status` with one value; there is no priority filter).

Deleted tasks are never listed. Setting a task to `cancelled` soft-deletes it (`task_update` sets `deleted_at`), so cancelled tasks are not listed either and `--status` has no `cancelled` value. Default output is one tab-separated line per task: number (`T-12`), id, status, priority (empty when unset), updated date (`YYYY-MM-DD`, in UTC), planned (`yes` or `no`) and the title (newlines and tabs become spaces, cut to 100 characters with `…`). No matching tasks print nothing (`[]` with `--json`). A task is planned when `metadata.plan` is an object whose `owner`, `goal`, `next_step` and `done_check` are all non-blank strings.

`--count` is one GET with `Prefer: count=exact` and `limit=1`; the number is the total in the response's `Content-Range` header, so it counts every matching row and is not capped by `--limit` (`--limit` and `--sort` are ignored with `--count`, and `--count` wins over `--json`).

Every task has a `number`, unique across all projects and never reused; there can be gaps. It needs migration 021: on a database without it `brain task list` (not `--count`) prints a message starting with `Task numbers need database migration 021 (tasks.number)` and exits 1 (see [`upgrading.md`](upgrading.md)). Scripts should use `--json`; `cut -f1` of the text output yields the number, which `brain task set` accepts.

Bad input (an unknown status, a number out of range, an unknown option) prints a message and exits 1 before any request.

### `brain task set`

`brain task set <id>` changes one task's status or priority, or adds a note to its history. It is the write companion of `task list`. It POSTs to the database function `task_apply_update` (migration 019) through PostgREST with the service key: the same function the MCP `task_update` tool uses, so each call is one atomic, row-locked write and the rules are the MCP tool's. **It needs migration 019**; on a database without it the command prints a message starting with ``task set needs database migration 019 (task_apply_update)``, followed by the `supabase db push --remote` hint, and exits 1 (see [`upgrading.md`](upgrading.md)).

```bash
brain task set 3f2b8c1e-9a4d-4c5e-8b7a-1d2e3f4a5b6c --status in_progress
brain task set T-12 --status in_progress                # by task number; 12 works too
brain task set 3f2b8c1e-9a4d-4c5e-8b7a-1d2e3f4a5b6c --status done --note "shipped in #120"
brain task set 3f2b8c1e-9a4d-4c5e-8b7a-1d2e3f4a5b6c --priority 1 --json
brain task set 3f2b8c1e-9a4d-4c5e-8b7a-1d2e3f4a5b6c --note="--force did not help"   # note that starts with --
```

| Option | Meaning |
| ------ | ------- |
| `<id>` | Required. A UUID (any 8-4-4-4-12 hex), `12` or `T-12`. Not `#12`: an unquoted `#12` is a shell comment, and a quoted one is rejected. A number costs one extra read (and needs migration 021). The id identifies the row, so there is no `--project`. |
| `--status <s>` | One of `open`, `in_progress`, `blocked`, `done`, `cancelled`. `task set --status cancelled` also sets `deleted_at` (a soft delete), so the task disappears from `task list`. |
| `--priority <N>` | An integer from 1 to 5. |
| `--note <text>` | A non-blank note. |
| `--json` | Print the compact echo `{id, number, status, priority, updated_at, history_len}` instead of a line. |

At least one of `--status`, `--priority` and `--note` is required. Each can be given once; a repeated flag is an error, not last-wins. Both `--flag value` and `--flag=value` work, and the flags and the id may come in any order. There is no way to clear a field (no `priority` null) and no flag for title, description or metadata; use the MCP `task_update` tool for those.

What happens is decided by the database function:

- A status change appends `{status, at, note}` to `status_history`, with the note when you gave one.
- A note alone, or with a status the task already has, appends a note-only entry (`kind: "note"`). A blank note is ignored by the function, so the CLI rejects it.
- A call with no `--priority`, no `--note` and a status the task already has changes nothing: it writes nothing and returns the current row, and `updated_at` does not move.
- `--priority` always writes, even when the value is the same: it runs the UPDATE and moves `updated_at`. That matters for `task list --stale-days`, which filters on `updated_at`.

Default output is one line in the `task list` format (tab-separated: number, id, status, priority, updated date, planned, title; the number is empty on a database without migration 021) for the row as it is now. An id that does not exist, or whose task is deleted or already cancelled, prints `Task not found` and exits 1 (the function returns no row for those; a cancelled task cannot be changed again). A note that starts with `--` must be written `--note=<text>`: in the space form `--note --force` the next word is taken for a flag and the call fails, as in `task list`. A note that is exactly `-h` or `--help` in the space form prints the help instead (the `task` command shows help for `-h` anywhere in its arguments); write `--note=-h`. Scripts that pass arbitrary text should always write `--note="$MSG"`, which covers both cases. Bad input prints a message and exits 1 before any request.

## Audit contradictions

```bash
brain audit                                   # last 50 candidates
brain audit --since 2026-04-01                # only thoughts since
brain audit --candidate-limit 30              # cap candidates
brain audit --verbose                         # per-row detail
```

The audit walks candidate thoughts, fetches embedding-similar neighbours, asks `gpt-4o-mini` whether each pair contradicts, and stores pairs above the confidence floor. (`--topic <slug>` is reserved and has no effect yet.)

Resolve one (this also captures an audit thought):

```bash
brain audit --resolve <id> --decision resolved --note "B supersedes A"
brain audit --resolve <id> --decision ignored
brain audit --resolve <id> --decision false_positive
```

The decision flows into future wiki compilations: `open` contradictions exclude both source thoughts; `resolved`, `ignored` and `false_positive` let them flow back. The resolve path updates `contradictions` through PostgREST, so it needs the service key.

## Errors

- **No API config:** prints the setup instructions.
- **Network error:** `Could not reach the API` plus the cause when Node reports one, and a hint to check your connection and `BRAIN_API_URL`.
- **Any failed server call:** `HTTP <status>: <error from the response>` (for `wiki refresh`, per slug).
- **401 / 403:** the same line plus a hint to check `BRAIN_SERVICE_KEY` / `service_key`.

More symptoms: [`troubleshooting.md`](troubleshooting.md).
