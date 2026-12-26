import { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { ToolDefinition } from './registry.js';
import { resolveTaskId, taskIdSchema } from './task-ref.js';
import { compactRow, historyLen, planOf, truncateCodePoints } from './task-shape.js';

export interface TaskGetParams {
  id: string | number;
  compact?: boolean;
  description_chars?: number;
}

const DEFAULT_DESCRIPTION_CHARS = 300;

export async function taskGet(supabase: SupabaseClient, params: TaskGetParams): Promise<string> {
  const { compact, description_chars } = params;

  const ref = await resolveTaskId(supabase, params.id);
  if ('error' in ref) {
    return JSON.stringify({ error: ref.error });
  }

  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('id', ref.id)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) {
    return JSON.stringify({ error: error.message });
  }

  if (!data) {
    return JSON.stringify({ error: 'not found' });
  }

  if (compact === true) {
    const row = data as Record<string, unknown>;
    const plan = planOf(row);
    const description =
      typeof row.description === 'string'
        ? truncateCodePoints(row.description, description_chars ?? DEFAULT_DESCRIPTION_CHARS)
        : null;
    return JSON.stringify({
      ...compactRow({ ...row, plan }),
      description,
      plan,
      history_len: historyLen(row),
    });
  }

  return JSON.stringify(data);
}

export const definition: ToolDefinition = {
  name: 'task_get',
  description:
    "Get a single task by ID. Returns the task row or {error:'not found'} if the task does not exist or has been deleted. " +
    'Every task has a number, unique across all projects and never reused, written T-12; id takes a UUID, 12 or T-12, not #12. ' +
    'Set compact=true for a small answer: the compact list row (incl. plan_shape: object, text, none or other) plus description (cut to description_chars, default 300), plan (metadata.plan) and history_len, without metadata or status_history.',
  schema: {
    id: taskIdSchema.describe('Task to retrieve: UUID, 12 or T-12.'),
    compact: z
      .boolean()
      .optional()
      .describe('Return the compact row plus description, plan and history_len.'),
    description_chars: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .optional()
      .describe('With compact: max description characters (default 300).'),
  },
  handler: (deps, params) => taskGet(deps.supabase, params as unknown as TaskGetParams),
};
