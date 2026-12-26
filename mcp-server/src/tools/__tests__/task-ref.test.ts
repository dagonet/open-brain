import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { MIGRATION_021_MISSING, resolveTaskId, taskIdSchema } from '../task-ref.js';
import { createMockSupabase } from './helpers.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const NO_COLUMN = { code: '42703', message: 'column tasks.number does not exist' };

type Mocks = Record<string, ReturnType<typeof vi.fn>>;

describe('resolveTaskId', () => {
  it.each([12, '12', 'T-12'])('%s resolves by number, not deleted, any project', async (ref) => {
    const mock = createMockSupabase();
    mock.resolvesWith({ id: UUID });
    const m = mock.client as unknown as Mocks;

    expect(await resolveTaskId(mock.client, ref)).toEqual({ id: UUID });

    expect(m.from).toHaveBeenCalledExactlyOnceWith('tasks');
    expect(m.select).toHaveBeenCalledExactlyOnceWith('id');
    expect(m.eq.mock.calls).toEqual([['number', 12]]);
    expect(m.is).toHaveBeenCalledExactlyOnceWith('deleted_at', null);
  });

  it('a UUID makes no query', async () => {
    const mock = createMockSupabase();
    expect(await resolveTaskId(mock.client, UUID)).toEqual({ id: UUID });
    expect((mock.client as unknown as Mocks).from).not.toHaveBeenCalled();
  });

  it('an unknown number is not found', async () => {
    const mock = createMockSupabase();
    mock.resolvesWith(null);
    expect(await resolveTaskId(mock.client, 'T-99')).toEqual({ error: 'not found' });
  });

  it('a missing column names migration 021', async () => {
    const mock = createMockSupabase();
    mock.resolvesWith(null, NO_COLUMN);

    const out = await resolveTaskId(mock.client, 12);

    expect(out).toEqual({ error: `${MIGRATION_021_MISSING} (${NO_COLUMN.message})` });
    expect(MIGRATION_021_MISSING).toContain('migration 021');
    expect(MIGRATION_021_MISSING).toContain('docs/upgrading.md');
  });

  it.each([{ message: 'boom' }, { code: '42703', message: 'column tasks.foo does not exist' }])(
    'other errors keep their message: $message',
    async (error) => {
      const mock = createMockSupabase();
      mock.resolvesWith(null, error);
      expect(await resolveTaskId(mock.client, 12)).toEqual({ error: error.message });
    },
  );
});

describe('taskIdSchema', () => {
  it.each([UUID, 'a0000000-0000-0000-0000-000000000001', '12', 'T-12', 12, 999999999])(
    'accepts %s',
    (id) => {
      expect(taskIdSchema.parse(id)).toBe(id);
    },
  );

  it.each([
    '#12',
    't-12',
    'T12',
    'T-0',
    'T-012',
    '0',
    ' T-12',
    '1234567890',
    '',
    0,
    -1,
    1.5,
    1000000000,
  ])('rejects %j with a message naming the accepted forms', (id) => {
    const result = taskIdSchema.safeParse(id);
    expect(result.success).toBe(false);
    const message = result.error?.issues[0].message;
    expect(message).toContain('UUID');
    expect(message).toContain('T-12');
  });

  it('publishes a plain JSON Schema (no transform)', () => {
    expect(() => z.toJSONSchema(z.object({ id: taskIdSchema }), { io: 'input' })).not.toThrow();
  });
});
