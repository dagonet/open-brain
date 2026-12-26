/** Task ids as callers give them: a UUID or a short task number (not a tool itself). */
import { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

/** Number form. At most 9 digits, so it always fits the `integer` column. */
const NUMBER_FORM = /^(?:T-)?([1-9]\d{0,8})$/;
const MAX_NUMBER = 999_999_999;
const ID_ERROR = 'id must be a task UUID or a task number (12 or T-12, not #12).';

export const MIGRATION_021_MISSING =
  'Task numbers need database migration 021 (tasks.number): run `supabase db push --remote` (link the checkout first), see docs/upgrading.md';

// The number branch repeats the message: zod reports a lone type-matching branch's own issue.
const error = { error: ID_ERROR };
export const taskIdSchema = z.union(
  [
    z.guid(),
    z.string().regex(NUMBER_FORM),
    z.number().int(error).min(1, error).max(MAX_NUMBER, error),
  ],
  error,
);

/** The message for a failed read; names migration 021 when the number column is missing. */
export function taskReadError(error: { code?: string; message: string }): string {
  return /column .*\bnumber\b.* does not exist/.test(error.message)
    ? `${MIGRATION_021_MISSING} (${error.message})`
    : error.message;
}

/** Number form: one read (number, not deleted). Anything else: returned as is, no query. */
export async function resolveTaskId(
  supabase: SupabaseClient,
  ref: string | number,
): Promise<{ id: string } | { error: string }> {
  const match = NUMBER_FORM.exec(String(ref));
  if (!match) {
    return { id: String(ref) };
  }

  // Numbers are unique across projects, so there is no project filter.
  const { data, error } = await supabase
    .from('tasks')
    .select('id')
    .eq('number', Number(match[1]))
    .is('deleted_at', null)
    .maybeSingle();

  if (error) {
    return { error: taskReadError(error) };
  }
  return data ? { id: (data as { id: string }).id } : { error: 'not found' };
}
