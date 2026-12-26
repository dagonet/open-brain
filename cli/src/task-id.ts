/**
 * Pure helpers for short task numbers (T-12). Mirrors mcp-server/src/tools/task-ref.ts
 * (the CLI package cannot import from the MCP server). No I/O here.
 */

/** Number form. At most 9 digits, so it always fits the `integer` column. */
const NUMBER_FORM = /^(?:T-)?([1-9]\d{0,8})$/;

export const MIGRATION_021_MISSING =
  'Task numbers need database migration 021 (tasks.number): run `supabase db push --remote` (link the checkout first), see docs/upgrading.md';

/** The number in `12` or `T-12`, else null. */
export function parseTaskNumber(raw: string): number | null {
  const match = NUMBER_FORM.exec(raw);
  return match ? Number(match[1]) : null;
}

/** `T-12`, or an empty string for a row from a database without migration 021. */
export function formatTaskNumber(n: number | null | undefined): string {
  return n === null || n === undefined ? '' : `T-${n}`;
}

/** Read of the UUID behind a number. Numbers are unique across projects: no project filter. */
export function buildTaskIdPath(n: number): string {
  return `tasks?select=id&number=eq.${n}&deleted_at=is.null`;
}

/** True when the error body says the `number` column is missing (migration 021 not applied). */
export function isMissingNumberColumn(data: unknown): boolean {
  if (data === null || typeof data !== 'object') return false;
  const { message } = data as { message?: unknown };
  return typeof message === 'string' && /column .*\bnumber\b.* does not exist/.test(message);
}
