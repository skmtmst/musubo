import { describe, expect, it } from 'vitest';
import { validateReferences, normalizeDefinition } from './friend-add-rules-definition.js';

function createMockDb(validRouteIds: string[]): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes('FROM entry_routes')) {
                return { results: validRouteIds.map((id) => ({ id })) };
              }
              return { results: [] };
            },
            async first() {
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

describe('friend-add-rules validateReferences: text本文ありのときはシナリオ必須にしない', () => {
  it('messageType=text かつ messageText ありなら scenarioId なしでもエラーにならない', async () => {
    const db = createMockDb(['route-1']);
    const def = normalizeDefinition({
      routeIds: ['route-1'],
      scenarioId: null,
      messageType: 'text',
      messageText: '友だち追加ありがとうございます！',
    });
    const errors = await validateReferences(db, 'acc-1', def, 'first_time', { isFallback: false });
    expect(errors).toEqual([]);
  });

  it('messageType=text でも本文が空で scenarioId も空ならエラーになる', async () => {
    const db = createMockDb(['route-1']);
    const def = normalizeDefinition({
      routeIds: ['route-1'],
      scenarioId: null,
      messageType: 'text',
      messageText: '   ',
    });
    const errors = await validateReferences(db, 'acc-1', def, 'first_time', { isFallback: false });
    expect(errors.some((e) => e.message.includes('シナリオ'))).toBe(true);
  });
});
