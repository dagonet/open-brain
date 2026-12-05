import { SupabaseClient } from '@supabase/supabase-js';
import { resolveProject } from '../config.js';
export interface ListRecentParams {
  days?: number;
  limit?: number;
  /** If omitted, falls back to OPEN_BRAIN_DEFAULT_PROJECT env var. */
  project?: string;
}
// Every thoughts column except the 1536-dim embedding (about 15-20 KB of JSON per row).
// Keep in sync with THOUGHT_COLUMNS in supabase/functions/_shared/process-thought.ts
// (same list, a separate runtime). Never add `embedding` to either.
const THOUGHT_COLUMNS = [
  'id',
  'idempotency_key',
  'raw_text',
  'embedding_model',
  'embedding_dimensions',
  'thought_type',
  'people',
  'topics',
  'action_items',
  'action_items_resolved',
  'source',
  'processing_status',
  'metadata',
  'deleted_at',
  'created_at',
  'updated_at',
  'project',
  'salience',
  'supersedes_id',
  'retrieval_count',
  'last_retrieved_at',
  'lifecycle_status',
].join(',');

export async function listRecent(
  supabase: SupabaseClient,
  params: ListRecentParams,
): Promise<string> {
  const { days = 7, limit = 20, project } = params;
  const since = new Date();
  since.setDate(since.getDate() - days);

  const effectiveProject = resolveProject(project);

  let query = supabase
    .from('thoughts')
    .select(THOUGHT_COLUMNS)
    .is('deleted_at', null)
    .gte('created_at', since.toISOString());

  if (effectiveProject) {
    query = query.eq('project', effectiveProject);
  }

  const { data, error } = await query.order('created_at', { ascending: false }).limit(limit);

  if (error) {
    return JSON.stringify({ error: error.message });
  }
  return JSON.stringify(data);
}

import { z } from 'zod';
import type { ToolDefinition } from './registry.js';

export const definition: ToolDefinition = {
  name: 'thoughts_recent',
  description:
    'List recent thoughts ordered by creation date. No embedding needed -- useful as a fallback when semantic search is unavailable.',
  schema: {
    days: z.number().optional().default(7).describe('Number of days to look back'),
    limit: z.number().optional().default(20).describe('Max results to return'),
    project: z
      .string()
      .optional()
      .describe(
        'Filter by project. Falls back to OPEN_BRAIN_DEFAULT_PROJECT env var if set and this param is omitted.',
      ),
  },
  handler: (deps, params) => listRecent(deps.supabase, params as ListRecentParams),
};
