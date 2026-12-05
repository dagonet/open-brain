import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import {
  DuplicateCandidate,
  ThoughtInput,
  ThoughtRecord,
  ProcessingResult,
  ThoughtType,
} from './types.ts';
import { generateEmbedding, extractMetadata, extractEntityDescriptions } from './openai.ts';
const ALLOWED_THOUGHT_TYPES: ThoughtType[] = [
  'decision',
  'insight',
  'meeting',
  'action',
  'reference',
  'question',
  'note',
];
const MAX_TEXT_LENGTH = 4000;
// Every thoughts column except the 1536-dim embedding (about 15-20 KB as JSON). No caller
// reads it back, so the lookup and the insert below name their columns instead of select('*').
// Keep in sync with THOUGHT_COLUMNS in mcp-server/src/tools/list-recent.ts (same list,
// a separate runtime). Never add `embedding` to either.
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
function getSupabaseClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
  }
  return createClient(url, key);
}
export async function processThought(input: ThoughtInput): Promise<ProcessingResult> {
  // 1. Validate input
  const trimmedText = input.text?.trim();
  if (!trimmedText) {
    throw new Error('Text is required and cannot be empty');
  }
  if (trimmedText.length > MAX_TEXT_LENGTH) {
    throw new Error(`Text exceeds maximum length of ${MAX_TEXT_LENGTH} characters`);
  }
  const supabase = getSupabaseClient();
  // 2. Check idempotency
  if (input.idempotency_key) {
    const { data: existing } = await supabase
      .from('thoughts')
      .select(THOUGHT_COLUMNS)
      .eq('idempotency_key', input.idempotency_key)
      .maybeSingle();
    if (existing) {
      return { thought: existing as unknown as ThoughtRecord, is_duplicate: true };
    }
  }
  // 3. Call embedding and metadata extraction in parallel
  let embedding: number[] | null = null;
  let thoughtType: ThoughtType = 'note';
  let salience: number | null = null;
  let people: string[] = [];
  let topics: string[] = [];
  let actionItems: string[] = [];
  let entityDescriptions: Array<{ entity_name: string; entity_type: string; description: string }> =
    [];
  let processingStatus: 'complete' | 'partial' | 'failed' = 'complete';
  const [embeddingResult, metadataResult, entityResult] = await Promise.allSettled([
    generateEmbedding(trimmedText),
    extractMetadata(trimmedText),
    extractEntityDescriptions(trimmedText),
  ]);
  if (embeddingResult.status === 'fulfilled') {
    embedding = embeddingResult.value;
  } else {
    console.error('Embedding generation failed:', embeddingResult.reason);
  }
  if (metadataResult.status === 'fulfilled') {
    const meta = metadataResult.value;
    // 4. Post-process metadata
    thoughtType = ALLOWED_THOUGHT_TYPES.includes(meta.thought_type as ThoughtType)
      ? (meta.thought_type as ThoughtType)
      : 'note';
    people = (meta.people ?? []).map((p: string) => p.trim());
    topics = (meta.topics ?? []).map((t: string) => t.toLowerCase().trim());
    actionItems = meta.action_items ?? [];
    salience =
      typeof meta.salience === 'number' && meta.salience >= 1 && meta.salience <= 5
        ? meta.salience
        : null;
  } else {
    console.error('Metadata extraction failed:', metadataResult.reason);
  }
  if (entityResult.status === 'fulfilled') {
    entityDescriptions = entityResult.value.entities ?? [];
  } else {
    console.error('Entity extraction failed:', entityResult.reason);
  }
  // 5. Determine processing status based on graceful degradation
  if (embeddingResult.status === 'rejected' && metadataResult.status === 'rejected') {
    processingStatus = 'failed';
  } else if (embeddingResult.status === 'rejected') {
    processingStatus = 'failed';
  } else if (metadataResult.status === 'rejected') {
    processingStatus = 'partial';
  }
  // 6. Insert into thoughts table
  const rawProject = input.project ?? (input.metadata?.project as string | undefined) ?? null;
  const effectiveProject = rawProject && rawProject.trim().length > 0 ? rawProject.trim() : null;
  const record: Record<string, unknown> = {
    raw_text: trimmedText,
    embedding: embedding ? '[' + embedding.join(',') + ']' : null,
    embedding_model: 'text-embedding-3-small',
    embedding_dimensions: 1536,
    thought_type: thoughtType,
    people,
    topics,
    action_items: actionItems,
    source: input.source,
    processing_status: processingStatus,
    metadata: input.metadata ?? {},
    project: effectiveProject,
    salience,
  };
  if (input.idempotency_key) {
    record.idempotency_key = input.idempotency_key;
  }
  const { data, error } = await supabase
    .from('thoughts')
    .insert(record)
    .select(THOUGHT_COLUMNS)
    .single();
  if (error) {
    throw new Error('Failed to insert thought: ' + error.message);
  }
  const thoughtId = (data as unknown as ThoughtRecord).id;
  // 7. Insert entity descriptions (best-effort, non-blocking)
  if (entityDescriptions.length > 0) {
    const rows = entityDescriptions.map((e) => ({
      thought_id: thoughtId,
      entity_name: e.entity_name,
      entity_type: e.entity_type || null,
      description: e.description,
    }));
    const { error: entityErr } = await supabase.from('entity_descriptions').insert(rows);
    if (entityErr) {
      console.error('Entity descriptions insert failed:', entityErr.message);
    }
  }

  // 8. Near-duplicate detection (best-effort, non-blocking)
  let duplicateCandidate: DuplicateCandidate | undefined;
  if (embedding) {
    const rawThreshold = parseFloat(Deno.env.get('NEAR_DUP_THRESHOLD') ?? '0.92');
    const threshold =
      Number.isNaN(rawThreshold) || rawThreshold <= 0 || rawThreshold > 1 ? 0.92 : rawThreshold;
    try {
      const { data: nearDups, error: nearDupErr } = await supabase.rpc('find_near_dups', {
        query_embedding: JSON.stringify(embedding),
        similarity_threshold: threshold,
        match_count: 5,
        exclude_id: thoughtId,
      });
      if (nearDupErr) {
        console.error('Near-dup query failed:', nearDupErr.message);
      } else if (nearDups && nearDups.length > 0) {
        const best = nearDups[0] as { id: string; raw_text: string; similarity: number };
        duplicateCandidate = {
          thought_id: best.id,
          raw_text_preview:
            best.raw_text.length > 120 ? best.raw_text.slice(0, 120) + '...' : best.raw_text,
          similarity: best.similarity,
        };
      }
    } catch (err) {
      console.error('Near-dup detection error:', err);
    }
  }

  return {
    thought: data as unknown as ThoughtRecord,
    is_duplicate: false,
    duplicate_candidate: duplicateCandidate,
  };
}
